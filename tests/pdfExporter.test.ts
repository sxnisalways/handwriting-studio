import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { SAMPLE_THAI_PARAGRAPH } from '../src/data/characterPacks';
import {
  A4_HEIGHT_PT,
  A4_WIDTH_PT,
  layoutDocument,
} from '../src/engine/layoutEngine';
import {
  exportLayoutToVectorPdf,
  exportOverlayToVectorPdf,
  generateSampleWorksheetPdf,
} from '../src/engine/pdfExporter';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import { createEmptyProfile } from '../src/storage/profileDb';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  type OverlayBox,
  type PaperTemplate,
} from '../src/types/handwriting';

describe('layoutEngine & pdfExporter — multi-page A4 Vector PDF', () => {
  it('paginates long Thai text into >= 2 pages and exports compact valid %PDF- bytes (< 1 MB)', async () => {
    const profile = createSampleProfile();
    const layout = layoutDocument(
      SAMPLE_THAI_PARAGRAPH,
      profile,
      DEFAULT_WRITER_SETTINGS,
      DEFAULT_HUMANIZER_SETTINGS
    );

    expect(layout.pageCount).toBeGreaterThanOrEqual(2);
    expect(layout.totalGlyphs).toBeGreaterThan(200);

    const pdfBytes = await exportLayoutToVectorPdf(layout, DEFAULT_WRITER_SETTINGS);
    expect(pdfBytes.byteLength).toBeGreaterThan(5000);
    // TASK-002 AC-2: optimized 2-page sample Thai Vector PDF must stay < 1,000,000 bytes
    expect(pdfBytes.byteLength).toBeLessThan(1_000_000);

    const header = new TextDecoder().decode(pdfBytes.slice(0, 5));
    expect(header).toBe('%PDF-');

    const loaded = await PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBe(layout.pageCount);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(2);

    const firstSize = loaded.getPage(0).getSize();
    expect(firstSize.width).toBeCloseTo(A4_WIDTH_PT, 1);
    expect(firstSize.height).toBeCloseTo(A4_HEIGHT_PT, 1);
  });

  it('exports cleanly for all seven GoodNotes paper templates and shifts Cornell body past cue divider (AC-3)', async () => {
    const { CORNELL_CUE_WIDTH_PT } = await import('../src/engine/layoutEngine');
    const profile = createSampleProfile();
    const templates: PaperTemplate[] = [
      'lined-cream',
      'lined-white',
      'dotted',
      'grid',
      'cornell',
      'yellow-legal',
      'blank',
    ];

    for (const paperTemplate of templates) {
      const settings = { ...DEFAULT_WRITER_SETTINGS, paperTemplate };
      const layout = layoutDocument(
        'สวัสดีครับ ทดสอบกระดาษ GoodNotes A4 (123)',
        profile,
        settings,
        DEFAULT_HUMANIZER_SETTINGS
      );
      if (paperTemplate === 'cornell') {
        const firstBase = layout.pages[0].lines[0].glyphs.find((g) => g.role === 'base')!;
        expect(firstBase.xPt).toBeGreaterThan(CORNELL_CUE_WIDTH_PT);
      }
      const pdfBytes = await exportLayoutToVectorPdf(layout, settings);
      expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');
      const loaded = await PDFDocument.load(pdfBytes);
      expect(loaded.getPageCount()).toBe(1);
    }
  });

  it('supports A4 landscape (841.89 x 595.28 pt) and portrait (595.28 x 841.89 pt) under 1 MB (AC-2)', async () => {
    const { getPageDimensionsPt } = await import('../src/engine/layoutEngine');
    const profile = createSampleProfile();

    expect(getPageDimensionsPt('portrait')).toEqual({
      widthPt: A4_WIDTH_PT,
      heightPt: A4_HEIGHT_PT,
    });
    expect(getPageDimensionsPt('landscape')).toEqual({
      widthPt: A4_HEIGHT_PT,
      heightPt: A4_WIDTH_PT,
    });

    const landscapeSettings = { ...DEFAULT_WRITER_SETTINGS, pageOrientation: 'landscape' as const };
    const landscapeLayout = layoutDocument(
      SAMPLE_THAI_PARAGRAPH,
      profile,
      landscapeSettings,
      DEFAULT_HUMANIZER_SETTINGS
    );
    expect(landscapeLayout.pageWidthPt).toBeCloseTo(A4_HEIGHT_PT, 2);
    expect(landscapeLayout.pageHeightPt).toBeCloseTo(A4_WIDTH_PT, 2);
    expect(landscapeLayout.pages[0].widthPt).toBeCloseTo(841.89, 2);
    expect(landscapeLayout.pages[0].heightPt).toBeCloseTo(595.28, 2);

    const landscapePdf = await exportLayoutToVectorPdf(landscapeLayout, landscapeSettings);
    expect(landscapePdf.byteLength).toBeLessThan(1_048_576);
    const loadedLandscape = await PDFDocument.load(landscapePdf);
    const lSize = loadedLandscape.getPage(0).getSize();
    expect(lSize.width).toBeCloseTo(841.89, 1);
    expect(lSize.height).toBeCloseTo(595.28, 1);

    const portraitSettings = { ...DEFAULT_WRITER_SETTINGS, pageOrientation: 'portrait' as const };
    const portraitLayout = layoutDocument(
      SAMPLE_THAI_PARAGRAPH,
      profile,
      portraitSettings,
      DEFAULT_HUMANIZER_SETTINGS
    );
    const portraitPdf = await exportLayoutToVectorPdf(portraitLayout, portraitSettings);
    expect(portraitPdf.byteLength).toBeLessThan(1_048_576);
    const loadedPortrait = await PDFDocument.load(portraitPdf);
    const pSize = loadedPortrait.getPage(0).getSize();
    expect(pSize.width).toBeCloseTo(595.28, 1);
    expect(pSize.height).toBeCloseTo(841.89, 1);
  });

  it('handles untrained characters with non-blocking fallback strokes without crashing', async () => {
    const emptyProfile = createEmptyProfile();
    const layout = layoutDocument(
      'ทดสอบที่ยังไม่ได้ฝึก ★',
      emptyProfile,
      DEFAULT_WRITER_SETTINGS,
      DEFAULT_HUMANIZER_SETTINGS
    );

    expect(layout.missingChars.length).toBeGreaterThan(0);
    expect(layout.totalGlyphs).toBeGreaterThan(5);

    const pdfBytes = await exportLayoutToVectorPdf(layout, DEFAULT_WRITER_SETTINGS);
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');
    const loaded = await PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBe(1);
  });

  it('exportOverlayToVectorPdf preserves multi-page PDF count & dimensions and writes overlay strokes', async () => {
    const worksheetBytes = await generateSampleWorksheetPdf();
    expect(new TextDecoder().decode(worksheetBytes.slice(0, 5))).toBe('%PDF-');

    const baseDoc = await PDFDocument.load(worksheetBytes);
    expect(baseDoc.getPageCount()).toBe(2);

    const profile = createSampleProfile();
    const boxes: OverlayBox[] = [
      {
        id: 'box-p1',
        pageIndex: 0,
        xPt: 60,
        yPt: 150,
        widthPt: 460,
        heightPt: 120,
        text: 'คำตอบข้อ 1: วันนี้เรียนเรื่องสระบน สระล่าง และวรรณยุกต์ไทย ที่ ขึ้น น้ำ ปิ่น ฝุ่น',
        fontSize: 16,
        lineHeight: 28,
        inkColor: '#1A3C8B',
        penWidth: 1.15,
      },
      {
        id: 'box-p2',
        pageIndex: 1,
        xPt: 60,
        yPt: 130,
        widthPt: 460,
        heightPt: 140,
        text: 'Page 2 Answer: Handwriting overlay vector test (123)',
        fontSize: 16,
        lineHeight: 28,
        inkColor: '#C62828',
        penWidth: 1.2,
      },
    ];

    const overlaidBytes = await exportOverlayToVectorPdf(
      worksheetBytes,
      boxes,
      profile,
      DEFAULT_HUMANIZER_SETTINGS
    );

    expect(new TextDecoder().decode(overlaidBytes.slice(0, 5))).toBe('%PDF-');
    expect(overlaidBytes.byteLength).toBeGreaterThan(worksheetBytes.byteLength);

    const loaded = await PDFDocument.load(overlaidBytes);
    expect(loaded.getPageCount()).toBe(2);
    const p1Size = loaded.getPage(0).getSize();
    const p2Size = loaded.getPage(1).getSize();
    expect(p1Size.width).toBeCloseTo(A4_WIDTH_PT, 1);
    expect(p1Size.height).toBeCloseTo(A4_HEIGHT_PT, 1);
    expect(p2Size.width).toBeCloseTo(A4_WIDTH_PT, 1);
    expect(p2Size.height).toBeCloseTo(A4_HEIGHT_PT, 1);
  });

  it('defaults to ballpen and emits distinct outlines and ExtGState opacity for pencil (AC-4)', async () => {
    const { getPenPresetConfig } = await import('../src/types/handwriting');
    const { getSvgPathFromStroke, renderStrokeOutline } = await import('../src/engine/strokeUtils');

    expect(DEFAULT_WRITER_SETTINGS.penPreset).toBe('ballpen');
    expect(getPenPresetConfig('ballpen').opacity).toBe(1.0);
    expect(getPenPresetConfig('fountain').opacity).toBe(1.0);
    expect(getPenPresetConfig('pencil').opacity).toBe(0.84);

    const pts: [number, number, number][] = [
      [10, 10, 0.25],
      [25, 14, 0.55],
      [42, 18, 0.85],
      [60, 20, 0.3],
    ];
    const ballPath = getSvgPathFromStroke(renderStrokeOutline(pts, 2.0, 'ballpen'));
    const fountainPath = getSvgPathFromStroke(renderStrokeOutline(pts, 2.0, 'fountain'));
    const pencilPath = getSvgPathFromStroke(renderStrokeOutline(pts, 2.0, 'pencil'));

    expect(ballPath).not.toBe(fountainPath);
    expect(ballPath).not.toBe(pencilPath);
    expect(fountainPath).not.toBe(pencilPath);

    // Export sample 2-page doc with pencil preset and verify ExtGState transparency & < 1 MB size
    const profile = createSampleProfile();
    const pencilSettings = { ...DEFAULT_WRITER_SETTINGS, penPreset: 'pencil' as const };
    const layout = layoutDocument(
      SAMPLE_THAI_PARAGRAPH,
      profile,
      pencilSettings,
      DEFAULT_HUMANIZER_SETTINGS
    );
    const pdfBytes = await exportLayoutToVectorPdf(layout, pencilSettings);
    expect(pdfBytes.byteLength).toBeLessThan(1_048_576);

    const loaded = await PDFDocument.load(pdfBytes);
    const pageDict = loaded.getPage(0).node;
    const resources = pageDict.Resources();
    const extGState = resources?.lookup(
      loaded.context.obj('ExtGState') as unknown as import('pdf-lib').PDFName
    );
    expect(extGState).toBeDefined();
  });
});
