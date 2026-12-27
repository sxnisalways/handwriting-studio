import { getPenPresetConfig, type WriterSettings } from '../types/handwriting';
import {
  A4_HEIGHT_PT,
  A4_WIDTH_PT,
  GRID_CELL_SIZE_PT,
  PAGE_MARGIN_LEFT_PT,
  getPaperPalette,
  type LayoutPage,
} from './layoutEngine';

export function renderPageToCanvas(
  canvas: HTMLCanvasElement,
  page: LayoutPage,
  writerSettings: WriterSettings,
  displayWidthPx: number
): void {
  const safeWidth = Math.max(240, Math.round(displayWidthPx));
  const scale = safeWidth / A4_WIDTH_PT;
  const displayHeightPx = Math.round(A4_HEIGHT_PT * scale);
  const dpr = typeof window !== 'undefined' ? Math.min(2.5, window.devicePixelRatio || 1) : 1;

  canvas.width = Math.round(safeWidth * dpr);
  canvas.height = Math.round(displayHeightPx * dpr);
  canvas.style.width = `${safeWidth}px`;
  canvas.style.height = `${displayHeightPx}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);

  const palette = getPaperPalette(writerSettings.paperTemplate);

  // Paper background
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, A4_WIDTH_PT, A4_HEIGHT_PT);

  // Horizontal ruled or grid lines
  if (palette.showHorizontalLines) {
    ctx.strokeStyle = palette.lineColor;
    ctx.lineWidth = writerSettings.paperTemplate === 'grid' ? 0.55 : 0.7;
    ctx.beginPath();
    for (const y of page.ruledLineYsPt) {
      ctx.moveTo(0, y);
      ctx.lineTo(A4_WIDTH_PT, y);
    }
    ctx.stroke();
  }

  // Vertical grid lines
  if (palette.showVerticalLines) {
    ctx.strokeStyle = palette.lineColor;
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    for (let x = GRID_CELL_SIZE_PT; x < A4_WIDTH_PT; x += GRID_CELL_SIZE_PT) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, A4_HEIGHT_PT);
    }
    ctx.stroke();
  }

  // Classic GoodNotes left margin line
  if (palette.showMarginLine) {
    ctx.strokeStyle = palette.marginLineColor;
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(PAGE_MARGIN_LEFT_PT - 10, 0);
    ctx.lineTo(PAGE_MARGIN_LEFT_PT - 10, A4_HEIGHT_PT);
    ctx.stroke();
  }

  // Subtle footer page number on preview
  ctx.fillStyle = '#94A3B8';
  ctx.font = '9px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`- ${page.pageNumber} -`, A4_WIDTH_PT / 2, A4_HEIGHT_PT - 22);

  // Draw glyph vector outlines
  const inkColor = writerSettings.inkColor;
  const presetConfig = getPenPresetConfig(writerSettings.penPreset);
  const inkOpacity = presetConfig.opacity;
  for (const line of page.lines) {
    for (const glyph of line.glyphs) {
      ctx.save();
      ctx.fillStyle = glyph.isFallback ? '#94A3B8' : inkColor;
      ctx.globalAlpha = glyph.isFallback ? 0.36 : inkOpacity;
      for (const svgPath of glyph.svgPaths) {
        if (typeof Path2D !== 'undefined') {
          ctx.fill(new Path2D(svgPath));
        }
      }
      ctx.restore();
    }
  }
}
