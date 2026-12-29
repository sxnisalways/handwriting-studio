import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PDFDocument, PDFRawStream } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudioWriter } from '../src/components/StudioWriter';
import { COMBINING_MARKS } from '../src/data/characterPacks';
import {
  MAX_MICRO_MORPH_XHEIGHT_RATIO,
  computeGlyphJitter,
  createSeededRng,
} from '../src/engine/humanizer';
import {
  A4_WIDTH_PT,
  PAGE_RIGHT_HARD_CLAMP_PT,
  buildOrganicUnderlinePoints,
  layoutDocument,
  layoutOverlayBox,
} from '../src/engine/layoutEngine';
import { drawHeadingUnderlineOnCanvas } from '../src/engine/paperRenderer';
import { exportLayoutToVectorPdf } from '../src/engine/pdfExporter';
import { computeInkBoundsPt } from '../src/engine/pngExporter';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import { getFallbackGlyphVariation } from '../src/engine/strokeUtils';
import {
  clusterThaiText,
  isThaiSyllableSafeBoundary,
  sanitizeInputText,
  segmentThaiWords,
  wrapParagraphClusters,
  wrapParagraphClustersWithMeta,
} from '../src/engine/thaiShaper';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  type HandwritingProfile,
  type OverlayBox,
} from '../src/types/handwriting';

async function inflatePdfBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  try {
    const stream = new Response(copy).body!.pipeThrough(new DecompressionStream('deflate'));
    return await new Response(stream).text();
  } catch {
    return new TextDecoder().decode(copy);
  }
}

async function decodePageStreams(doc: PDFDocument, pageIndex: number): Promise<string[]> {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const decoded: string[] = [];

  const pushStream = async (obj: unknown) => {
    if (obj instanceof PDFRawStream) {
      decoded.push(await inflatePdfBytes(obj.contents));
    }
  };

  if (contents) {
    const looked = doc.context.lookup(contents);
    if (looked && 'asArray' in looked && typeof looked.asArray === 'function') {
      for (const ref of looked.asArray()) {
        await pushStream(doc.context.lookup(ref));
      }
    } else {
      await pushStream(looked);
    }
  }
  return decoded;
}

describe('TASK-011 — AC-1: Zero-Tofu & AI Punctuation Normalizer', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('normalizes curly quotes, ellipsis, dashes, bullets and strips PUA/FFFC/FFFD/variation selectors', () => {
    const dirty =
      '“คำพูด” ‘เดี่ยว’ ฯลฯ… ข้อ–หนึ่ง—สอง−สาม • หัวข้อ▪ย่อย\uE000\uE200\uF8FF\uFFFC\uFFFD\uFE0F\u200B\u{F0001}จบ';
    const cleaned = sanitizeInputText(dirty);
    expect(cleaned).toBe('"คำพูด" \'เดี่ยว\' ฯลฯ... ข้อ-หนึ่ง-สอง-สาม - หัวข้อ-ย่อยจบ');
    expect(cleaned).not.toMatch(/[\uE000-\uF8FF\uFE00-\uFE0F\uFFFC\uFFFD\u200B\u{F0000}-\u{10FFFF}]/u);
  });

  it('produces 0 tofu fallback glyphs for ได้ตามกฎหมาย\\uE200\\uFFFC🔥 and populates skippedUnsupportedChars', () => {
    const profile = createSampleProfile();
    const layout = layoutDocument(
      'ได้ตามกฎหมาย\uE200\uFFFC🔥',
      profile,
      DEFAULT_WRITER_SETTINGS,
      DEFAULT_HUMANIZER_SETTINGS
    );

    const allGlyphs = layout.pages.flatMap((p) => p.lines.flatMap((l) => l.glyphs));
    expect(allGlyphs.filter((g) => g.isFallback)).toHaveLength(0);
    expect(allGlyphs.map((g) => g.char)).not.toContain('🔥');
    expect(allGlyphs.map((g) => g.char)).not.toContain('\uE200');
    expect(allGlyphs.map((g) => g.char)).not.toContain('\uFFFC');
    expect(layout.missingChars).toEqual([]);
    expect(layout.skippedUnsupportedChars).toEqual(['🔥']);

    // Direct fallback lookup for unsupported emoji/symbol returns zero strokes (no tofu box)
    const emojiFallback = getFallbackGlyphVariation('🔥');
    expect(emojiFallback.strokes).toEqual([]);
    expect(emojiFallback.advanceWidth).toBe(0);

    // Overlay mode also skips unsupported emoji cleanly
    const box: OverlayBox = {
      id: 'zero-tofu-ov',
      pageIndex: 0,
      xPt: 40,
      yPt: 80,
      widthPt: 300,
      heightPt: 100,
      text: 'ได้ตามกฎหมาย\uE200\uFFFC🔥',
      fontSize: 16,
      lineHeight: 24,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
      penPreset: 'ballpen',
    };
    const ov = layoutOverlayBox(box, profile, DEFAULT_HUMANIZER_SETTINGS);
    expect(ov.glyphs.filter((g) => g.isFallback)).toHaveLength(0);
    expect(ov.skippedUnsupportedChars).toEqual(['🔥']);
  });

  it('displays data-testid="skipped-chars-notice" in StudioWriter when unsupported symbols are pasted', () => {
    const profile = createSampleProfile();
    render(
      React.createElement(StudioWriter, {
        profile,
        onJumpToTrainChar: () => {},
      })
    );

    expect(screen.queryByTestId('skipped-chars-notice')).toBeNull();
    const textarea = screen.getByTestId('writer-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: '# หัวข้อ\nได้ตามกฎหมาย\uE200\uFFFC🔥' },
    });

    const notice = screen.getByTestId('skipped-chars-notice');
    expect(notice.textContent).toContain('🔥');
    expect(notice.textContent).toContain('1');
  });
});

describe('TASK-011 — AC-2: Humanizer v3 Anti-Font-Uniformity Engine', () => {
  it('exposes calibrated v3 defaults and MAX_MICRO_MORPH_XHEIGHT_RATIO === 0.05', () => {
    expect(MAX_MICRO_MORPH_XHEIGHT_RATIO).toBe(0.05);
    expect(DEFAULT_HUMANIZER_SETTINGS.microMorph).toBe(55);
    expect(DEFAULT_HUMANIZER_SETTINGS.sizeJitter).toBe(6);
    expect(DEFAULT_HUMANIZER_SETTINGS.tiltJitter).toBe(3);
    expect(DEFAULT_HUMANIZER_SETTINGS.baselineDrift).toBe(8);
    expect(DEFAULT_HUMANIZER_SETTINGS.marginDrift).toBe(8);
    expect(DEFAULT_HUMANIZER_SETTINGS.spacingJitter).toBe(6);
    expect(DEFAULT_HUMANIZER_SETTINGS.slantMomentum).toBe(55);
    expect(DEFAULT_HUMANIZER_SETTINGS.opticalKerning).toBe(true);
  });

  it('generates distinct bounded scaleX, scaleY, shearX, strokeWidthScale and morphed paths on 1-variation กกกกก', () => {
    const baseSample = createSampleProfile();
    const singleVarProfile: HandwritingProfile = {
      ...baseSample,
      glyphs: {
        ก: [baseSample.glyphs['ก'][0]],
      },
    };

    const layoutA = layoutDocument(
      'กกกกก',
      singleVarProfile,
      { ...DEFAULT_WRITER_SETTINGS, penPreset: 'ballpen' },
      DEFAULT_HUMANIZER_SETTINGS
    );
    const layoutB = layoutDocument(
      'กกกกก',
      singleVarProfile,
      { ...DEFAULT_WRITER_SETTINGS, penPreset: 'ballpen' },
      DEFAULT_HUMANIZER_SETTINGS
    );
    // 100% deterministic for identical seed
    expect(layoutA).toEqual(layoutB);

    const glyphs = layoutA.pages[0].lines[0].glyphs;
    expect(glyphs).toHaveLength(5);

    const scaleXSet = new Set(glyphs.map((g) => g.scaleX));
    const scaleYSet = new Set(glyphs.map((g) => g.scaleY));
    const shearSet = new Set(glyphs.map((g) => g.shearX));
    const widthScaleSet = new Set(glyphs.map((g) => g.strokeWidthScale));
    const normalizedPathSet = new Set(glyphs.map((g) => g.centerlinePaths?.[0] ?? ''));

    expect(scaleXSet.size).toBeGreaterThan(3);
    expect(scaleYSet.size).toBeGreaterThan(3);
    expect(shearSet.size).toBeGreaterThan(3);
    expect(widthScaleSet.size).toBeGreaterThan(3);
    expect(normalizedPathSet.size).toBe(5);

    for (const g of glyphs) {
      expect(g.scaleX).toBeGreaterThanOrEqual(0.88);
      expect(g.scaleX).toBeLessThanOrEqual(1.12);
      expect(g.scaleY).toBeGreaterThanOrEqual(0.88);
      expect(g.scaleY).toBeLessThanOrEqual(1.12);
      expect(Math.abs(g.shearX ?? 0)).toBeLessThanOrEqual(0.06);
      expect(g.strokeWidthScale).toBeGreaterThanOrEqual(0.94);
      expect(g.strokeWidthScale).toBeLessThanOrEqual(1.06);
    }

    // Stress-test extreme slider bounds on computeGlyphJitter
    const rng = createSeededRng(20261229);
    for (let i = 0; i < 300; i++) {
      const j = computeGlyphJitter(rng, {
        seed: 20261229,
        sizeJitter: 10,
        tiltJitter: 5,
        spacingJitter: 12,
        baselineDrift: 100,
        microMorph: 100,
        slantMomentum: 100,
        marginDrift: 100,
      });
      expect(j.scaleX).toBeGreaterThanOrEqual(0.88);
      expect(j.scaleX).toBeLessThanOrEqual(1.12);
      expect(j.scaleY).toBeGreaterThanOrEqual(0.88);
      expect(j.scaleY).toBeLessThanOrEqual(1.12);
      expect(Math.abs(j.shearX)).toBeLessThanOrEqual(0.06);
      expect(j.strokeWidthScale).toBeGreaterThanOrEqual(0.94);
      expect(j.strokeWidthScale).toBeLessThanOrEqual(1.06);
    }
  });
});

describe('TASK-011 — AC-3: Syllable-Safe Thai Wrapping', () => {
  it('merges ICU-split inseparable ก+ระ and never splits มีการก / ระทำผิด or leaves 1–2 cluster stubs', () => {
    const legal = 'มีการกระทำผิดตามมาตราดังกล่าวแล้ว';
    const segs = segmentThaiWords(legal);
    expect(segs.some((s) => s.includes('การกระ'))).toBe(true);
    expect(segs).not.toContain('การก');

    // Verify syllable-safe boundary predicate explicitly rejects ก|ระ and stubs
    const wordClusters = clusterThaiText('การกระทำผิด');
    const splitAtRak = wordClusters.findIndex((_, idx) =>
      wordClusters.slice(0, idx).map((c) => c.raw).join('') === 'การก'
    );
    expect(splitAtRak).toBeGreaterThan(0);
    expect(isThaiSyllableSafeBoundary(wordClusters, splitAtRak)).toBe(false);
    expect(isThaiSyllableSafeBoundary(wordClusters, 2)).toBe(false);
    expect(isThaiSyllableSafeBoundary(wordClusters, wordClusters.length - 2)).toBe(false);

    // Sweep widths forcing every possible wrap point on legal text
    for (let maxW = 8; maxW <= 20; maxW += 0.5) {
      const lines = wrapParagraphClusters(legal, maxW, () => 0.9, undefined, {
        naturalWrap: true,
        minBreakGapPt: 28,
        maxSqueezeRatio: 0.90,
        xHeightPt: 10.8,
      });
      const lineStrs = lines.map((l) => l.map((c) => c.raw).join(''));
      for (let i = 0; i < lineStrs.length - 1; i++) {
        expect(lineStrs[i].endsWith('การก') && lineStrs[i + 1].startsWith('ระ')).toBe(false);
        expect(lineStrs[i].endsWith('ก') && lineStrs[i + 1].startsWith('ระ')).toBe(false);
      }
      for (const l of lines) {
        if (l.length > 0) {
          expect(COMBINING_MARKS.has(l[0].base)).toBe(false);
        }
      }
      expect(lineStrs.join('')).toBe(legal);
    }
  });

  it('keeps advance squeeze in [0.90, 1.0] and stays strictly inside Paper Mode and Overlay Mode bounds', () => {
    const profile = createSampleProfile();
    const legalLong =
      'ตามพระราชบัญญัติโรงงาน พ.ศ. 2535 มีการกระทำผิดตามมาตราดังกล่าวแล้ว ผู้ประกอบกิจการต้องปฏิบัติตามคำสั่งของพนักงานเจ้าหน้าที่อย่างเคร่งครัด หากฝ่าฝืนอาจต้องรับโทษตามที่กฎหมายบัญญัติไว้';
    const metaLines = wrapParagraphClustersWithMeta(legalLong, 12, () => 0.85, undefined, {
      naturalWrap: true,
      minBreakGapPt: 28,
      xHeightPt: 10.8,
    });
    for (const ml of metaLines) {
      expect(ml.advanceScale).toBeGreaterThanOrEqual(0.90);
      expect(ml.advanceScale).toBeLessThanOrEqual(1.0);
    }

    const doc = layoutDocument(
      legalLong,
      profile,
      { ...DEFAULT_WRITER_SETTINGS, naturalWrap: true },
      DEFAULT_HUMANIZER_SETTINGS
    );
    const maxAllowedX = A4_WIDTH_PT - PAGE_RIGHT_HARD_CLAMP_PT;
    for (const page of doc.pages) {
      for (const line of page.lines) {
        expect(line.advanceScale ?? 1).toBeGreaterThanOrEqual(0.90);
        expect(line.advanceScale ?? 1).toBeLessThanOrEqual(1.0);
        for (const g of line.glyphs) {
          expect(g.xPt).toBeLessThanOrEqual(maxAllowedX);
        }
      }
    }

    const box: OverlayBox = {
      id: 'syllable-ov',
      pageIndex: 0,
      xPt: 50,
      yPt: 80,
      widthPt: 250,
      heightPt: 240,
      text: legalLong,
      fontSize: 16,
      lineHeight: 24,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
      penPreset: 'ballpen',
    };
    const ov = layoutOverlayBox(box, profile, DEFAULT_HUMANIZER_SETTINGS);
    for (const g of ov.glyphs) {
      expect(g.xPt).toBeLessThanOrEqual(box.xPt + box.widthPt);
    }
  });
});

describe('TASK-011 — AC-4: Organic Hand-Drawn Red Heading Underlines', () => {
  it('generates deterministic 6–10 point seeded polylines with subtle vertical variance <= 0.8 pt and overshoot', () => {
    const ptsA = buildOrganicUnderlinePoints(52, 220, 70, 123456);
    const ptsB = buildOrganicUnderlinePoints(52, 220, 70, 123456);
    const ptsC = buildOrganicUnderlinePoints(52, 220, 70, 654321);

    expect(ptsA).toEqual(ptsB);
    expect(ptsA).not.toEqual(ptsC);
    expect(ptsA.length).toBeGreaterThanOrEqual(6);
    expect(ptsA.length).toBeLessThanOrEqual(10);

    const dys = ptsA.map((p) => p.yPt - 70);
    const minDy = Math.min(...dys);
    const maxDy = Math.max(...dys);
    expect(maxDy - minDy).toBeGreaterThan(0.05);
    expect(Math.max(Math.abs(minDy), Math.abs(maxDy))).toBeLessThanOrEqual(0.8);

    // Overshoot within [-1, +3] pt on both ends
    const leftOvershoot = 52 - ptsA[0].xPt;
    const rightOvershoot = ptsA[ptsA.length - 1].xPt - 220;
    expect(leftOvershoot).toBeGreaterThanOrEqual(-1.01);
    expect(leftOvershoot).toBeLessThanOrEqual(3.01);
    expect(rightOvershoot).toBeGreaterThanOrEqual(-1.01);
    expect(rightOvershoot).toBeLessThanOrEqual(3.01);
  });

  it('renders the exact organic polyline consistently in Canvas, Vector PDF, and PNG bounds', async () => {
    const profile = createSampleProfile();
    const layout = layoutDocument(
      '# หัวข้อบทที่ 1\nเนื้อหาปกติใต้หัวข้อ',
      profile,
      DEFAULT_WRITER_SETTINGS,
      DEFAULT_HUMANIZER_SETTINGS
    );
    const headingLine = layout.pages[0].lines[0];
    expect(headingLine.isHeading).toBe(true);
    const ul = headingLine.underline!;
    expect(ul.points).toBeDefined();
    expect(ul.points!.length).toBeGreaterThanOrEqual(6);
    expect(ul.points!.length).toBeLessThanOrEqual(10);

    // Canvas polyline check
    const moveTo = vi.fn();
    const lineTo = vi.fn();
    const stroke = vi.fn();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo,
      lineTo,
      stroke,
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
    } as unknown as CanvasRenderingContext2D;
    drawHeadingUnderlineOnCanvas(ctx, ul);
    expect(moveTo).toHaveBeenCalledTimes(1);
    expect(lineTo).toHaveBeenCalledTimes(ul.points!.length - 1);
    expect(stroke).toHaveBeenCalledTimes(1);

    // Vector PDF polyline check
    const pdfBytes = await exportLayoutToVectorPdf(layout, DEFAULT_WRITER_SETTINGS);
    const doc = await PDFDocument.load(pdfBytes);
    const streams = await decodePageStreams(doc, 0);
    const underlineStream = streams.find((s) => s.includes('0.776 0.027 0.031 RG'));
    expect(underlineStream).toBeDefined();
    const lCount = (underlineStream!.match(/\bl\b/g) ?? []).length;
    expect(lCount).toBe(ul.points!.length - 1);

    // PNG ink bounds include underline overshoot points
    const bounds = computeInkBoundsPt(layout.pages[0], 0);
    expect(bounds).not.toBeNull();
    const minUlX = Math.min(...ul.points!.map((p) => p.xPt));
    const maxUlX = Math.max(...ul.points!.map((p) => p.xPt));
    expect(bounds!.minX).toBeLessThanOrEqual(minUlX);
    expect(bounds!.maxX).toBeGreaterThanOrEqual(maxUlX);
  });
});
