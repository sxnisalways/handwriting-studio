import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { SAMPLE_THAI_PARAGRAPH } from '../src/data/characterPacks';
import {
  A4_HEIGHT_PT,
  A4_WIDTH_PT,
  layoutDocument,
} from '../src/engine/layoutEngine';
import { exportLayoutToVectorPdf } from '../src/engine/pdfExporter';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import { createEmptyProfile } from '../src/storage/profileDb';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  type PaperTemplate,
} from '../src/types/handwriting';

describe('layoutEngine & pdfExporter — multi-page A4 Vector PDF', () => {
  it('paginates long Thai text into >= 2 pages and exports valid %PDF- bytes', async () => {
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

    const header = new TextDecoder().decode(pdfBytes.slice(0, 5));
    expect(header).toBe('%PDF-');

    const loaded = await PDFDocument.load(pdfBytes);
    expect(loaded.getPageCount()).toBe(layout.pageCount);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(2);

    const firstSize = loaded.getPage(0).getSize();
    expect(firstSize.width).toBeCloseTo(A4_WIDTH_PT, 1);
    expect(firstSize.height).toBeCloseTo(A4_HEIGHT_PT, 1);
  });

  it('exports cleanly for all four paper templates', async () => {
    const profile = createSampleProfile();
    const templates: PaperTemplate[] = ['lined-cream', 'lined-white', 'grid', 'blank'];

    for (const paperTemplate of templates) {
      const settings = { ...DEFAULT_WRITER_SETTINGS, paperTemplate };
      const layout = layoutDocument(
        'สวัสดีครับ ทดสอบกระดาษ GoodNotes A4 (123)',
        profile,
        settings,
        DEFAULT_HUMANIZER_SETTINGS
      );
      const pdfBytes = await exportLayoutToVectorPdf(layout, settings);
      expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');
      const loaded = await PDFDocument.load(pdfBytes);
      expect(loaded.getPageCount()).toBe(1);
    }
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
});
