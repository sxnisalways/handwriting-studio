import { describe, expect, it } from 'vitest';
import {
  COMBINING_MARKS,
} from '../src/data/characterPacks';
import { findLineAndCharAtPoint } from '../src/components/PagePreviewCanvas';
import {
  A4_WIDTH_PT,
  CORNELL_BODY_MARGIN_LEFT_PT,
  PAGE_MARGIN_LEFT_NATURAL_PT,
  PAGE_MARGIN_LEFT_PT,
  PAGE_MARGIN_RIGHT_NATURAL_PT,
  PAGE_MARGIN_RIGHT_PT,
  PAGE_RIGHT_HARD_CLAMP_PT,
  computeLineRightEdgeJitterPt,
  computeRuledLineYs,
  layoutDocument,
  layoutOverlayBox,
  type LayoutPage,
} from '../src/engine/layoutEngine';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import {
  clusterThaiText,
  sanitizeInputText,
  wrapParagraphClustersWithMeta,
} from '../src/engine/thaiShaper';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  type OverlayBox,
} from '../src/types/handwriting';

const profile = createSampleProfile();

const LEGAL_THAI_TEXT =
  'ตามพระราชบัญญัติโรงงาน พ.ศ. 2535 กระทรวงอุตสาหกรรมได้กำหนดให้ผู้ประกอบกิจการดำเนินการตามคำสั่งของพนักงานเจ้าหน้าที่อย่างเคร่งครัด หากฝ่าฝืนหรือไม่ปฏิบัติตามคำสั่งดังกล่าวอาจต้องรับโทษตามที่กฎหมายบัญญัติไว้ ทั้งนี้เพื่อให้การกำกับดูแลโรงงานอุตสาหกรรมเป็นไปอย่างมีประสิทธิภาพและปลอดภัยต่อสิ่งแวดล้อมได้ตามกฎหมาย\u200B\uFEFF';

function measureLineRightEdge(page: LayoutPage): number[] {
  const rightEdges: number[] = [];
  for (const line of page.lines) {
    const spans = line.clusterSpans;
    if (spans && spans.length > 0) {
      const last = spans[spans.length - 1];
      rightEdges.push(last.xPt + last.advancePt);
    } else if (line.glyphs.length > 0) {
      rightEdges.push(Math.max(...line.glyphs.map((g) => g.xPt)));
    }
  }
  return rightEdges;
}

describe('TASK-010 — Invisible Character Scrubber (AC-1)', () => {
  it('strips zero-width/format/control chars and normalizes Unicode spaces while preserving newlines/tabs/text', () => {
    const dirty =
      'ได้ตามกฎหมาย\u200B\u200C\u200D\u2060\uFEFF\u00AD\x00\x07\x1F\x7F\r\nบรรทัดที่\u00A0สอง\u202F\tOK!';
    const cleaned = sanitizeInputText(dirty);
    expect(cleaned).toBe('ได้ตามกฎหมาย\nบรรทัดที่ สอง \tOK!');
    expect(cleaned).not.toMatch(/[\u200B\u200C\u200D\u2060\uFEFF\u00AD]/);
    expect(cleaned).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/);
  });

  it('produces zero missing-char fallbacks in layoutDocument for text with trailing \\u200B\\uFEFF', () => {
    const result = layoutDocument(
      'ได้ตามกฎหมาย\u200B\uFEFF',
      profile,
      DEFAULT_WRITER_SETTINGS,
      DEFAULT_HUMANIZER_SETTINGS
    );
    expect(result.missingChars).toHaveLength(0);
    expect(result.totalGlyphs).toBeGreaterThan(0);

    const allChars = result.pages.flatMap((p) => p.lines.flatMap((l) => l.glyphs.map((g) => g.char)));
    expect(allChars).not.toContain('\u200B');
    expect(allChars).not.toContain('\uFEFF');
  });

  it('scrubs invisible characters in layoutOverlayBox as well', () => {
    const box: OverlayBox = {
      id: 'scrub-box',
      pageIndex: 0,
      xPt: 50,
      yPt: 80,
      widthPt: 300,
      heightPt: 120,
      text: 'ได้ตามกฎหมาย\u200B\uFEFF\u00A0ครับ',
      fontSize: 16,
      lineHeight: 24,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
      penPreset: 'ballpen',
    };
    const res = layoutOverlayBox(box, profile, DEFAULT_HUMANIZER_SETTINGS);
    expect(res.missingChars).toHaveLength(0);
    expect(res.glyphs.map((g) => g.char)).not.toContain('\u200B');
    expect(res.glyphs.map((g) => g.char)).not.toContain('\uFEFF');
  });
});

describe('TASK-010 — Natural Right-Edge Thai Wrap & Cluster Safety (AC-2)', () => {
  it('reduces average trailing right-edge whitespace and varies line endings vs naturalWrap: false', () => {
    const naturalLayout = layoutDocument(
      LEGAL_THAI_TEXT,
      profile,
      { ...DEFAULT_WRITER_SETTINGS, naturalWrap: true },
      DEFAULT_HUMANIZER_SETTINGS
    );
    const rigidLayout = layoutDocument(
      LEGAL_THAI_TEXT,
      profile,
      { ...DEFAULT_WRITER_SETTINGS, naturalWrap: false },
      DEFAULT_HUMANIZER_SETTINGS
    );

    const naturalEdges = measureLineRightEdge(naturalLayout.pages[0]);
    const rigidEdges = measureLineRightEdge(rigidLayout.pages[0]);

    // Compare non-final wrapped lines
    const natBody = naturalEdges.slice(0, -1);
    const rigBody = rigidEdges.slice(0, -1);
    expect(natBody.length).toBeGreaterThanOrEqual(2);
    expect(rigBody.length).toBeGreaterThanOrEqual(2);

    const avgTrailingNat =
      natBody.reduce((acc, x) => acc + (A4_WIDTH_PT - x), 0) / natBody.length;
    const avgTrailingRig =
      rigBody.reduce((acc, x) => acc + (A4_WIDTH_PT - x), 0) / rigBody.length;

    expect(avgTrailingNat).toBeLessThan(avgTrailingRig);

    // Line-break diversity across consecutive lines
    const roundedEdges = new Set(natBody.map((x) => Math.round(x)));
    expect(roundedEdges.size).toBeGreaterThan(1);

    // Hard right clamp: every glyph stays inside pageWidth - 12 pt
    const maxAllowedX = A4_WIDTH_PT - PAGE_RIGHT_HARD_CLAMP_PT;
    for (const page of naturalLayout.pages) {
      page.lines.forEach((line, idx) => {
        const isLastLine = idx === page.lines.length - 1;
        expect(line.advanceScale ?? 1).toBeGreaterThanOrEqual(isLastLine ? 0.88 : 0.90);
        expect(line.advanceScale ?? 1).toBeLessThanOrEqual(1.0);
        for (const glyph of line.glyphs) {
          expect(glyph.xPt).toBeLessThanOrEqual(maxAllowedX);
        }
      });
    }
  });

  it('produces deterministic per-line right-edge jitter within bounds for paper and overlay modes', () => {
    for (let i = 0; i < 50; i++) {
      const paperJitter = computeLineRightEdgeJitterPt(20260418, 0, i, true, 'paper');
      expect(paperJitter).toBeGreaterThanOrEqual(-2);
      expect(paperJitter).toBeLessThanOrEqual(8);

      const overlayJitter = computeLineRightEdgeJitterPt(20260418, 0, i, true, 'overlay');
      expect(overlayJitter).toBeGreaterThanOrEqual(-6);
      expect(overlayJitter).toBeLessThanOrEqual(0);

      expect(computeLineRightEdgeJitterPt(20260418, 0, i, false, 'paper')).toBe(0);
    }
    // Same seed/page/line gives identical jitter
    expect(computeLineRightEdgeJitterPt(123, 1, 4, true, 'paper')).toBe(
      computeLineRightEdgeJitterPt(123, 1, 4, true, 'paper')
    );
  });

  it('never splits a Thai consonant from its upper/lower vowels or tone marks when breaking long words', () => {
    const longWordSentence =
      'ผู้ประกอบกิจการกระทรวงอุตสาหกรรมดำเนินการตามคำสั่งพระราชบัญญัติโรงงานอย่างเคร่งครัด';
    const wrapped = wrapParagraphClustersWithMeta(
      longWordSentence,
      14,
      () => 0.85,
      undefined,
      {
        naturalWrap: true,
        minBreakGapPt: 28,
        maxSqueezeRatio: 0.94,
        xHeightPt: 10.8,
      }
    );

    expect(wrapped.length).toBeGreaterThan(2);
    for (const line of wrapped) {
      expect(line.advanceScale).toBeGreaterThanOrEqual(0.94);
      expect(line.advanceScale).toBeLessThanOrEqual(1.0);
      if (line.clusters.length > 0) {
        // First cluster on any wrapped line must never be a standalone combining mark detached from its consonant
        expect(COMBINING_MARKS.has(line.clusters[0].base)).toBe(false);
        expect(line.clusters[0].raw).not.toBe('ำ');
      }
    }

    // Rejoined text matches original paragraph verbatim
    const rejoined = wrapped.map((l) => l.clusters.map((c) => c.raw).join('')).join('');
    expect(rejoined).toBe(longWordSentence);
  });

  it('keeps overlay box glyphs strictly inside horizontal box bounds', () => {
    const box: OverlayBox = {
      id: 'bounds-box',
      pageIndex: 0,
      xPt: 60,
      yPt: 100,
      widthPt: 260,
      heightPt: 200,
      text: LEGAL_THAI_TEXT,
      fontSize: 16,
      lineHeight: 24,
      inkColor: '#1A3C8B',
      penWidth: 1.1,
      penPreset: 'ballpen',
    };
    const res = layoutOverlayBox(box, profile, DEFAULT_HUMANIZER_SETTINGS);
    expect(res.lineCount).toBeGreaterThan(1);
    for (const g of res.glyphs) {
      expect(g.xPt).toBeLessThanOrEqual(box.xPt + box.widthPt);
    }
  });
});

describe('TASK-010 — GoodNotes Line-Spacing Presets & Tap-to-Edit Mapping (AC-3, AC-7)', () => {
  it('supports 17.5 pt tight GoodNotes line spacing accurately', () => {
    const { spacing, ys } = computeRuledLineYs('lined-cream', 17.5);
    expect(spacing).toBe(17.5);
    expect(ys.length).toBeGreaterThan(10);
    expect(Number((ys[1] - ys[0]).toFixed(2))).toBe(17.5);
  });

  it('maps LayoutLine sourceStart/sourceEnd cleanly back to sanitized input text and handles tap hit-testing', () => {
    const sample = '# หัวข้อ\nตามพระราชบัญญัติโรงงาน กระทรวงอุตสาหกรรมดำเนินการตามคำสั่งได้ตามกฎหมาย\u200B\uFEFF';
    const sanitized = sanitizeInputText(sample);
    const layout = layoutDocument(sample, profile, DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS);
    const page = layout.pages[0];

    expect(page.lines.length).toBeGreaterThanOrEqual(2);
    for (const line of page.lines) {
      expect(line.sourceStart).toBeDefined();
      expect(line.sourceEnd).toBeDefined();
      expect(line.sourceText).toBe(sanitized.slice(line.sourceStart!, line.sourceEnd!));
    }

    // Heading line preserves '# ' prefix outside sourceStart..sourceEnd
    expect(page.lines[0].isHeading).toBe(true);
    expect(page.lines[0].sourceText).toBe('หัวข้อ');

    // Hit-test middle of the second line -> returns valid grapheme-safe charIndex
    const targetLine = page.lines[1];
    const midSpan = targetLine.clusterSpans![Math.floor(targetLine.clusterSpans!.length / 2)];
    const hit = findLineAndCharAtPoint(
      page,
      midSpan.xPt + midSpan.advancePt * 0.25,
      targetLine.baselineYPt,
      DEFAULT_WRITER_SETTINGS.lineHeight
    );
    expect(hit).not.toBeNull();
    expect(hit!.lineInfo.lineIndex).toBe(targetLine.lineIndex);
    expect(hit!.charIndex).toBe(midSpan.start);
    expect(hit!.lineInfo.lineText).toBe(targetLine.sourceText);

    // Ensure returned charIndex never splits a Thai grapheme cluster
    const clusters = clusterThaiText(sanitized);
    const validBoundaries = new Set<number>([0]);
    let pos = 0;
    for (const c of clusters) {
      pos += c.raw.length;
      validBoundaries.add(pos);
    }
    expect(validBoundaries.has(hit!.charIndex)).toBe(true);
  });
});

describe('TASK-012 — Closer-to-Edge Margins, 16 pt Break Gap & Anti-Orphan Pull (AC-1, AC-2)', () => {
  it('uses 36/18 pt closer margins and 12 pt hard clamp when naturalWrap is true, while preserving Cornell & legacy 52/48 pt', () => {
    expect(PAGE_MARGIN_LEFT_NATURAL_PT).toBe(36);
    expect(PAGE_MARGIN_RIGHT_NATURAL_PT).toBe(18);
    expect(PAGE_RIGHT_HARD_CLAMP_PT).toBe(12);
    expect(PAGE_MARGIN_LEFT_PT).toBe(52);
    expect(PAGE_MARGIN_RIGHT_PT).toBe(48);

    const noDriftHumanizer = { ...DEFAULT_HUMANIZER_SETTINGS, marginDrift: 0 };

    const natDoc = layoutDocument(
      'ทดสอบระยะขอบกระดาษ',
      profile,
      { ...DEFAULT_WRITER_SETTINGS, paperTemplate: 'lined-cream', naturalWrap: true },
      noDriftHumanizer
    );
    expect(natDoc.pages[0].lines[0].glyphs[0].xPt).toBeCloseTo(36, 1);

    const legacyDoc = layoutDocument(
      'ทดสอบระยะขอบกระดาษ',
      profile,
      { ...DEFAULT_WRITER_SETTINGS, paperTemplate: 'lined-cream', naturalWrap: false },
      noDriftHumanizer
    );
    expect(legacyDoc.pages[0].lines[0].glyphs[0].xPt).toBeCloseTo(52, 1);

    const cornellDoc = layoutDocument(
      'ทดสอบระยะขอบคอร์เนล',
      profile,
      { ...DEFAULT_WRITER_SETTINGS, paperTemplate: 'cornell', naturalWrap: true },
      noDriftHumanizer
    );
    expect(cornellDoc.pages[0].lines[0].glyphs[0].xPt).toBeCloseTo(CORNELL_BODY_MARGIN_LEFT_PT, 1);
  });

  it('defaults minBreakGapPt to 16 pt so long Thai words break/fill closer to the right edge than 28 pt', () => {
    const sample = 'การดำเนินงานกระทรวงอุตสาหกรรม';
    // Fixed width where remaining gap after prefix falls between 16 pt and 28 pt (xHeightPt = 10.8 -> 1.48..2.59 xH)
    const defaultWrapped = wrapParagraphClustersWithMeta(
      sample,
      12.4,
      () => 1,
      undefined,
      { naturalWrap: true, maxSqueezeRatio: 0.99, xHeightPt: 10.8 }
    );
    const wideGapWrapped = wrapParagraphClustersWithMeta(
      sample,
      12.4,
      () => 1,
      undefined,
      { naturalWrap: true, minBreakGapPt: 28, maxSqueezeRatio: 0.99, xHeightPt: 10.8 }
    );
    expect(defaultWrapped[0].clusters.length).toBeGreaterThanOrEqual(wideGapWrapped[0].clusters.length);
  });

  it('pulls a short orphan trailing line onto the previous line when advanceScale >= 0.88', () => {
    // Line 1: 10 clusters ("กขคงจฉชซฌญ", width 10.0) + " " (1.0) + "ดีๆ" (2 clusters: "ดี" + "ๆ", width 2.0) = 13.0
    // On maxWidth 11.5 -> requiredScale = 11.5/13.0 = 0.8846 >= 0.88
    // maxSqueezeRatio = 0.95 prevents normal-line squeeze (0.8846 < 0.95), so only anti-orphan pull can merge it!
    const text = 'กขคงจฉชซฌญ ดีๆ';
    const wrapped = wrapParagraphClustersWithMeta(
      text,
      11.5,
      () => 1,
      undefined,
      { naturalWrap: true, maxSqueezeRatio: 0.95, xHeightPt: 10.8 }
    );
    expect(wrapped).toHaveLength(1);
    expect(wrapped[0].advanceScale).toBeGreaterThanOrEqual(0.88);
    expect(wrapped[0].advanceScale).toBeLessThan(0.95);
    expect(wrapped[0].clusters.map((c) => c.raw).join('')).toBe(text);
    expect(wrapped[0].sourceStart).toBe(0);
    expect(wrapped[0].sourceEnd).toBe(text.length);

    // Same setup with tighter maxWidth 10.0 -> requiredScale = 10.0/13.0 = 0.769 < 0.88 -> must NOT merge
    const notMerged = wrapParagraphClustersWithMeta(
      text,
      10.0,
      () => 1,
      undefined,
      { naturalWrap: true, maxSqueezeRatio: 0.95, xHeightPt: 10.8 }
    );
    expect(notMerged.length).toBeGreaterThanOrEqual(2);
  });
});

