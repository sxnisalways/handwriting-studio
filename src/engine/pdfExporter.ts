import { PDFDocument, rgb, type RGB } from 'pdf-lib';
import type { WriterSettings } from '../types/handwriting';
import {
  A4_HEIGHT_PT,
  A4_WIDTH_PT,
  GRID_CELL_SIZE_PT,
  PAGE_MARGIN_LEFT_PT,
  getPaperPalette,
  type LayoutDocumentResult,
} from './layoutEngine';

function hexToRgb(hex: string): RGB {
  const cleaned = hex.trim().replace(/^#/, '');
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return rgb(0.102, 0.235, 0.545); // fallback #1A3C8B
  }
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

/**
 * Generates a crisp multi-page A4 (595.28 x 841.89 pt) Vector PDF using pdf-lib.
 * Every glyph outline is emitted as a true vector SVG path (drawSvgPath) so
 * handwriting remains razor-sharp at any zoom level in GoodNotes.
 */
export async function exportLayoutToVectorPdf(
  layout: LayoutDocumentResult,
  writerSettings: WriterSettings
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle('Handwriting Studio Document');
  pdfDoc.setCreator('Handwriting Studio PWA');
  pdfDoc.setProducer('pdf-lib (Vector Paths)');

  const palette = getPaperPalette(writerSettings.paperTemplate);
  const bgColor = hexToRgb(palette.background);
  const lineColor = hexToRgb(palette.lineColor);
  const marginLineColor = hexToRgb(palette.marginLineColor);
  const inkColor = hexToRgb(writerSettings.inkColor);
  const fallbackColor = rgb(0.58, 0.64, 0.72);

  for (const layoutPage of layout.pages) {
    const page = pdfDoc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);

    // 1. Vector paper background fill
    page.drawRectangle({
      x: 0,
      y: 0,
      width: A4_WIDTH_PT,
      height: A4_HEIGHT_PT,
      color: bgColor,
    });

    // 2. Vector horizontal ruled / grid lines (convert top-down y to PDF bottom-up y)
    if (palette.showHorizontalLines) {
      const thickness = writerSettings.paperTemplate === 'grid' ? 0.45 : 0.65;
      for (const yTop of layoutPage.ruledLineYsPt) {
        const pdfY = A4_HEIGHT_PT - yTop;
        page.drawLine({
          start: { x: 0, y: pdfY },
          end: { x: A4_WIDTH_PT, y: pdfY },
          thickness,
          color: lineColor,
        });
      }
    }

    // 3. Vector vertical grid lines
    if (palette.showVerticalLines) {
      for (let x = GRID_CELL_SIZE_PT; x < A4_WIDTH_PT; x += GRID_CELL_SIZE_PT) {
        page.drawLine({
          start: { x, y: 0 },
          end: { x, y: A4_HEIGHT_PT },
          thickness: 0.45,
          color: lineColor,
        });
      }
    }

    // 4. GoodNotes-style vertical margin rule
    if (palette.showMarginLine) {
      page.drawLine({
        start: { x: PAGE_MARGIN_LEFT_PT - 10, y: 0 },
        end: { x: PAGE_MARGIN_LEFT_PT - 10, y: A4_HEIGHT_PT },
        thickness: 0.8,
        color: marginLineColor,
      });
    }

    // 5. Draw every perfect-freehand glyph outline as a filled vector SVG path.
    // pdf-lib drawSvgPath applies translate(x, y) + scale(1, -1), so y = A4_HEIGHT_PT
    // maps top-down SVG coordinates directly onto PDF page space.
    for (const line of layoutPage.lines) {
      for (const glyph of line.glyphs) {
        const color = glyph.isFallback ? fallbackColor : inkColor;
        const opacity = glyph.isFallback ? 0.36 : 0.96;
        for (const svgPath of glyph.svgPaths) {
          if (!svgPath) continue;
          page.drawSvgPath(svgPath, {
            x: 0,
            y: A4_HEIGHT_PT,
            color,
            opacity,
          });
        }
      }
    }
  }

  return pdfDoc.save();
}

export async function shareOrDownloadPdf(
  pdfBytes: Uint8Array,
  filename = `handwriting-${new Date().toISOString().slice(0, 10)}.pdf`
): Promise<'shared' | 'downloaded'> {
  // Copy into a plain ArrayBuffer-backed Uint8Array for strict BlobPart compatibility
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: 'application/pdf' });

  if (typeof navigator !== 'undefined' && typeof File !== 'undefined') {
    const file = new File([blob], filename, { type: 'application/pdf' });
    const canShareFiles =
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] });

    if (canShareFiles) {
      try {
        await navigator.share({
          files: [file],
          title: 'Handwriting Studio PDF',
        });
        return 'shared';
      } catch (err) {
        // If user explicitly cancelled share sheet, don't force an unwanted download
        if (err instanceof DOMException && err.name === 'AbortError') {
          return 'shared';
        }
        // Otherwise fall back to standard download
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'downloaded';
}
