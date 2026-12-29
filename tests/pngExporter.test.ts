import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudioWriter } from '../src/components/StudioWriter';
import { SAMPLE_THAI_PARAGRAPH } from '../src/data/characterPacks';
import {
  HEADING_SCALE,
  HEADING_UNDERLINE_COLOR,
  layoutDocument,
} from '../src/engine/layoutEngine';
import { exportLayoutToVectorPdf } from '../src/engine/pdfExporter';
import {
  DEFAULT_PNG_EXPORT_SCALE,
  MAX_PNG_CANVAS_DIM,
  MAX_PNG_CANVAS_PIXELS,
  computeInkBoundsPt,
  computeSafePngScale,
  copyPngBlobToClipboard,
  renderLayoutPageToTransparentPngBlob,
  splitTextIntoBlocks,
} from '../src/engine/pngExporter';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
} from '../src/types/handwriting';

describe('pngExporter & heading markup — TASK-008 AC-1 / AC-2 / AC-3', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('AC-1: splitTextIntoBlocks splits multi-paragraph Thai text, trims blank lines, and ignores whitespace-only blocks', () => {
    expect(splitTextIntoBlocks('')).toEqual([]);
    expect(splitTextIntoBlocks('   \n\n\t\n  ')).toEqual([]);

    const sample =
      '\n\n  # หัวข้อหลัก\nบรรทัดย่อยของหัวข้อ  \n\n   \n\nย่อหน้าที่สองภาษาไทย\r\n\r\nย่อหน้าที่สาม\n\n';
    expect(splitTextIntoBlocks(sample)).toEqual([
      '# หัวข้อหลัก\nบรรทัดย่อยของหัวข้อ',
      'ย่อหน้าที่สองภาษาไทย',
      'ย่อหน้าที่สาม',
    ]);
  });

  it('AC-1: # heading strips #, scales larger than body text, and attaches #C62828 red underline metadata', () => {
    const profile = createSampleProfile();
    const layout = layoutDocument(
      '# หัวข้อ\nหัวข้อ',
      profile,
      DEFAULT_WRITER_SETTINGS,
      { ...DEFAULT_HUMANIZER_SETTINGS, sizeJitter: 0, tiltJitter: 0, spacingJitter: 0, baselineDrift: 0, microMorph: 0, slantMomentum: 0, marginDrift: 0 }
    );

    expect(layout.pages[0].lines.length).toBe(2);
    const headingLine = layout.pages[0].lines[0];
    const bodyLine = layout.pages[0].lines[1];

    expect(headingLine.isHeading).toBe(true);
    expect(headingLine.glyphs.some((g) => g.char === '#')).toBe(false);
    expect(headingLine.underline).toBeDefined();
    expect(headingLine.underline?.color).toBe(HEADING_UNDERLINE_COLOR);
    expect(headingLine.underline!.endXPt).toBeGreaterThan(headingLine.underline!.startXPt);
    expect(headingLine.underline!.yPt).toBeGreaterThan(headingLine.baselineYPt);

    expect(bodyLine.isHeading).toBeUndefined();
    expect(bodyLine.underline).toBeUndefined();

    const headingBase = headingLine.glyphs.find((g) => g.role === 'base')!;
    const bodyBase = bodyLine.glyphs.find((g) => g.role === 'base')!;
    expect(headingBase.sizeScale).toBeCloseTo(bodyBase.sizeScale * HEADING_SCALE, 2);
  });

  it('AC-2: computeSafePngScale defaults to 4x and clamps within iPad Safari limits (4096 px / 16M px)', () => {
    expect(DEFAULT_PNG_EXPORT_SCALE).toBe(4);

    // Small sticker block stays at full 4x
    expect(computeSafePngScale(300, 120, DEFAULT_PNG_EXPORT_SCALE)).toBe(4);

    // Full A4 page (595.28 x 841.89 pt) exceeds 16M px at 4x (2381 x 3368 = 8M px, actually OK!)
    const a4Scale = computeSafePngScale(595.28, 841.89, 4);
    expect(595.28 * a4Scale).toBeLessThanOrEqual(MAX_PNG_CANVAS_DIM);
    expect(841.89 * a4Scale).toBeLessThanOrEqual(MAX_PNG_CANVAS_DIM);
    expect(595.28 * a4Scale * 841.89 * a4Scale).toBeLessThanOrEqual(MAX_PNG_CANVAS_PIXELS);

    // Oversized canvas (1500 x 1500 pt) gets clamped to fit <= 4096 px edge AND <= 16M px
    const largeScale = computeSafePngScale(1500, 1500, 4);
    expect(largeScale).toBeLessThan(4);
    expect(1500 * largeScale).toBeLessThanOrEqual(MAX_PNG_CANVAS_DIM);
    expect(1500 * largeScale * 1500 * largeScale).toBeLessThanOrEqual(MAX_PNG_CANVAS_PIXELS);
  });

  it('AC-2: computeInkBoundsPt calculates tight bounds including heading underlines and returns null when empty', () => {
    const profile = createSampleProfile();
    const emptyLayout = layoutDocument('', profile, DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS);
    expect(computeInkBoundsPt(emptyLayout.pages[0], 4)).toBeNull();

    const layout = layoutDocument('# สวัสดี', profile, DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS);
    const boundsNoPad = computeInkBoundsPt(layout.pages[0], 0);
    const boundsWithPad = computeInkBoundsPt(layout.pages[0], 4);

    expect(boundsNoPad).not.toBeNull();
    expect(boundsWithPad).not.toBeNull();
    expect(boundsNoPad!.width).toBeLessThan(layout.pages[0].widthPt);
    expect(boundsNoPad!.height).toBeLessThan(layout.pages[0].heightPt);
    expect(boundsWithPad!.width).toBeCloseTo(boundsNoPad!.width + 8, 2);
    expect(boundsWithPad!.height).toBeCloseTo(boundsNoPad!.height + 8, 2);
  });

  it('AC-2: renderLayoutPageToTransparentPngBlob preserves transparency (no fillRect), uses high-quality smoothing, and emits image/png', async () => {
    const profile = createSampleProfile();
    const layout = layoutDocument('# หัวข้อทดสอบ\nสวัสดี', profile, DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS);

    const fillRect = vi.fn();
    const clearRect = vi.fn();
    const setTransform = vi.fn();
    const save = vi.fn();
    const restore = vi.fn();
    const fill = vi.fn();
    const beginPath = vi.fn();
    const moveTo = vi.fn();
    const quadraticCurveTo = vi.fn();
    const strokeStyles: string[] = [];
    const stroke = vi.fn(() => {
      strokeStyles.push(fakeCtx.strokeStyle);
    });

    const fakeCtx = {
      fillRect,
      clearRect,
      setTransform,
      save,
      restore,
      fill,
      beginPath,
      moveTo,
      quadraticCurveTo,
      stroke,
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      globalAlpha: 1,
    };

    const origCreateElement = document.createElement.bind(document);
    let capturedMime = '';
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => fakeCtx),
      toBlob: vi.fn((cb: BlobCallback, mimeType?: string) => {
        capturedMime = mimeType ?? '';
        cb(new Blob(['png-bytes'], { type: 'image/png' }));
      }),
    } as unknown as HTMLCanvasElement;

    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName.toLowerCase() === 'canvas') return mockCanvas;
      return origCreateElement(tagName);
    });

    vi.stubGlobal('Path2D', class MockPath2D { d: string; constructor(d: string) { this.d = d; } });

    const blob = await renderLayoutPageToTransparentPngBlob(layout.pages[0], DEFAULT_WRITER_SETTINGS);

    expect(blob).toBeInstanceOf(Blob);
    expect(capturedMime).toBe('image/png');
    expect(fillRect).not.toHaveBeenCalled();
    expect(clearRect).toHaveBeenCalledTimes(1);
    expect(fakeCtx.imageSmoothingEnabled).toBe(true);
    expect(fakeCtx.imageSmoothingQuality).toBe('high');
    expect(mockCanvas.width).toBeGreaterThan(0);
    expect(mockCanvas.height).toBeGreaterThan(0);
    expect(mockCanvas.width).toBeLessThanOrEqual(MAX_PNG_CANVAS_DIM);
    expect(mockCanvas.height).toBeLessThanOrEqual(MAX_PNG_CANVAS_DIM);
    // TASK-009: default ballpen uses round-capped/round-joined stroked centerlines (never polygon fill)
    expect(fill).not.toHaveBeenCalled();
    expect(stroke).toHaveBeenCalled();
    expect(fakeCtx.lineCap).toBe('round');
    expect(fakeCtx.lineJoin).toBe('round');
    expect(strokeStyles).toContain(HEADING_UNDERLINE_COLOR);
    expect(strokeStyles).toContain(DEFAULT_WRITER_SETTINGS.inkColor);

    // Fountain preset must still use polygon outline fill()
    const fountainSettings = { ...DEFAULT_WRITER_SETTINGS, penPreset: 'fountain' as const };
    const fountainLayout = layoutDocument('# หัวข้อ', profile, fountainSettings, DEFAULT_HUMANIZER_SETTINGS);
    fill.mockClear();
    stroke.mockClear();
    await renderLayoutPageToTransparentPngBlob(fountainLayout.pages[0], fountainSettings);
    expect(fill).toHaveBeenCalled();
  });

  it('AC-2: copyPngBlobToClipboard returns copied when supported and fallback when unavailable or rejected', async () => {
    const blob = new Blob(['test'], { type: 'image/png' });

    // Unavailable clipboard API
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    expect(await copyPngBlobToClipboard(blob)).toBe('fallback');

    // Supported & succeeds
    const writeSpy = vi.fn().mockResolvedValue(undefined);
    class MockClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
    }
    vi.stubGlobal('ClipboardItem', MockClipboardItem);
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: writeSpy },
      configurable: true,
    });
    expect(await copyPngBlobToClipboard(blob)).toBe('copied');
    expect(writeSpy).toHaveBeenCalledTimes(1);

    // Rejected by browser policy
    writeSpy.mockRejectedValueOnce(new Error('Permission denied'));
    expect(await copyPngBlobToClipboard(blob)).toBe('fallback');
  });

  it('AC-3: 2-page Thai sample Vector PDF with # headings remains < 1.0 MB (1,048,576 bytes)', async () => {
    const profile = createSampleProfile();
    const layout = layoutDocument(
      `# หัวข้อบทที่ 1 การสรุปบทเรียน\n${SAMPLE_THAI_PARAGRAPH}`,
      profile,
      DEFAULT_WRITER_SETTINGS,
      DEFAULT_HUMANIZER_SETTINGS
    );

    expect(layout.pageCount).toBeGreaterThanOrEqual(2);
    expect(layout.pages[0].lines[0].isHeading).toBe(true);
    expect(layout.pages[0].lines[0].underline?.color).toBe(HEADING_UNDERLINE_COLOR);

    const pdfBytes = await exportLayoutToVectorPdf(layout, DEFAULT_WRITER_SETTINGS);
    expect(pdfBytes.byteLength).toBeLessThan(1_048_576);
    const loaded = await PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBe(layout.pageCount);
  });

  it('AC-5 UI integration: StudioWriter renders GoodNotes transparent PNG sticker bar and separated blocks', () => {
    const profile = createSampleProfile();
    render(
      React.createElement(StudioWriter, {
        profile,
        onJumpToTrainChar: () => {},
      })
    );

    expect(screen.getByTestId('goodnotes-sticker-panel')).toBeTruthy();
    expect(screen.getByTestId('copy-page-png-btn')).toBeTruthy();
    expect(screen.getByTestId('download-page-png-btn')).toBeTruthy();

    const textarea = screen.getByTestId('writer-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: '# หัวข้อทดสอบ\nรายละเอียดหัวข้อ\n\nย่อหน้าที่สองสำหรับแยกบล็อก',
      },
    });

    expect(screen.getByTestId('sticker-block-item-0')).toBeTruthy();
    expect(screen.getByTestId('sticker-block-item-1')).toBeTruthy();
    expect(screen.getByTestId('copy-block-png-btn-0')).toBeTruthy();
    expect(screen.getByTestId('download-block-png-btn-1')).toBeTruthy();
  });
});
