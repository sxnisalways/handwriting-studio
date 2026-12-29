import { getPenPresetConfig, type WriterSettings } from '../types/handwriting';
import {
  A4_HEIGHT_PT,
  A4_WIDTH_PT,
  CORNELL_CUE_WIDTH_PT,
  CORNELL_HEADER_Y_PT,
  CORNELL_SUMMARY_HEIGHT_PT,
  DOT_GRID_SPACING_PT,
  GRID_CELL_SIZE_PT,
  PAGE_MARGIN_LEFT_PT,
  getPaperPalette,
  type LayoutLineUnderline,
  type LayoutPage,
} from './layoutEngine';

export function drawHeadingUnderlineOnCanvas(
  ctx: CanvasRenderingContext2D,
  underline: LayoutLineUnderline
): void {
  const { startXPt, endXPt, yPt, color, thicknessPt, points } = underline;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = thicknessPt;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (points && points.length >= 2) {
    ctx.moveTo(points[0].xPt, points[0].yPt);
    if (typeof ctx.lineTo === 'function') {
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].xPt, points[i].yPt);
      }
    } else {
      // Exact straight polyline segments for minimal mock contexts lacking lineTo
      for (let i = 1; i < points.length; i++) {
        const p0 = points[i - 1];
        const p1 = points[i];
        ctx.quadraticCurveTo(
          (p0.xPt + p1.xPt) * 0.5,
          (p0.yPt + p1.yPt) * 0.5,
          p1.xPt,
          p1.yPt
        );
      }
    }
  } else {
    const midX = (startXPt + endXPt) * 0.5;
    ctx.moveTo(startXPt, yPt);
    ctx.quadraticCurveTo(midX, yPt - 0.65, endXPt, yPt + 0.35);
  }
  ctx.stroke();
  ctx.restore();
}

export function renderPageToCanvas(
  canvas: HTMLCanvasElement,
  page: LayoutPage,
  writerSettings: WriterSettings,
  displayWidthPx: number
): void {
  const pageWidthPt = page.widthPt || A4_WIDTH_PT;
  const pageHeightPt = page.heightPt || A4_HEIGHT_PT;
  const safeWidth = Math.max(240, Math.round(displayWidthPx));
  const scale = safeWidth / pageWidthPt;
  const displayHeightPx = Math.round(pageHeightPt * scale);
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
  ctx.fillRect(0, 0, pageWidthPt, pageHeightPt);

  // Dotted GoodNotes paper template (18 pt dot grid)
  if (palette.showDots) {
    ctx.fillStyle = palette.dotColor ?? palette.lineColor;
    for (let y = DOT_GRID_SPACING_PT * 2; y <= pageHeightPt - DOT_GRID_SPACING_PT; y += DOT_GRID_SPACING_PT) {
      for (let x = DOT_GRID_SPACING_PT; x < pageWidthPt; x += DOT_GRID_SPACING_PT) {
        ctx.beginPath();
        ctx.arc(x, y, 0.85, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Cornell Notes structure (header bar, cue column divider, summary band, ruled notes lines)
  if (palette.isCornell) {
    const summaryTopY = pageHeightPt - CORNELL_SUMMARY_HEIGHT_PT;

    // Subtle header rule
    ctx.strokeStyle = palette.marginLineColor;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(0, CORNELL_HEADER_Y_PT);
    ctx.lineTo(pageWidthPt, CORNELL_HEADER_Y_PT);
    ctx.stroke();

    // Horizontal ruled lines strictly inside the notes body (right of cue divider)
    ctx.strokeStyle = palette.lineColor;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (const y of page.ruledLineYsPt) {
      if (y > CORNELL_HEADER_Y_PT && y < summaryTopY) {
        ctx.moveTo(CORNELL_CUE_WIDTH_PT, y);
        ctx.lineTo(pageWidthPt, y);
      }
    }
    ctx.stroke();

    // Cue column vertical divider
    ctx.strokeStyle = palette.marginLineColor;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(CORNELL_CUE_WIDTH_PT, CORNELL_HEADER_Y_PT);
    ctx.lineTo(CORNELL_CUE_WIDTH_PT, summaryTopY);
    ctx.stroke();

    // Bottom summary divider
    ctx.beginPath();
    ctx.moveTo(0, summaryTopY);
    ctx.lineTo(pageWidthPt, summaryTopY);
    ctx.stroke();

    // Subtle section labels
    ctx.fillStyle = '#9AA5B4';
    ctx.font = '600 8px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('TITLE / DATE', 24, CORNELL_HEADER_Y_PT - 14);
    ctx.fillText('CUES', 24, CORNELL_HEADER_Y_PT + 16);
    ctx.fillText('NOTES', CORNELL_CUE_WIDTH_PT + 16, CORNELL_HEADER_Y_PT + 16);
    ctx.fillText('SUMMARY', 24, summaryTopY + 16);
  } else if (palette.showHorizontalLines) {
    // Horizontal ruled or grid lines
    ctx.strokeStyle = palette.lineColor;
    ctx.lineWidth = writerSettings.paperTemplate === 'grid' ? 0.55 : 0.7;
    ctx.beginPath();
    for (const y of page.ruledLineYsPt) {
      ctx.moveTo(0, y);
      ctx.lineTo(pageWidthPt, y);
    }
    ctx.stroke();
  }

  // Vertical grid lines
  if (palette.showVerticalLines) {
    ctx.strokeStyle = palette.lineColor;
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    for (let x = GRID_CELL_SIZE_PT; x < pageWidthPt; x += GRID_CELL_SIZE_PT) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, pageHeightPt);
    }
    ctx.stroke();
  }

  // Classic GoodNotes left margin line (double red rule for yellow legal pad)
  if (palette.showMarginLine) {
    ctx.strokeStyle = palette.marginLineColor;
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(PAGE_MARGIN_LEFT_PT - 10, 0);
    ctx.lineTo(PAGE_MARGIN_LEFT_PT - 10, pageHeightPt);
    if (palette.doubleMarginLine) {
      ctx.moveTo(PAGE_MARGIN_LEFT_PT - 13, 0);
      ctx.lineTo(PAGE_MARGIN_LEFT_PT - 13, pageHeightPt);
    }
    ctx.stroke();
  }

  // Subtle footer page number on preview
  ctx.fillStyle = '#94A3B8';
  ctx.font = '9px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`- ${page.pageNumber} -`, pageWidthPt / 2, pageHeightPt - 22);

  // Draw glyph vector strokes (round-capped centerlines for ballpen, filled outlines for fountain/pencil)
  const inkColor = writerSettings.inkColor;
  const presetConfig = getPenPresetConfig(writerSettings.penPreset);
  const inkOpacity = presetConfig.opacity;
  const isBallpen = presetConfig.id === 'ballpen';
  for (const line of page.lines) {
    for (const glyph of line.glyphs) {
      ctx.save();
      const color = glyph.isFallback ? '#94A3B8' : inkColor;
      ctx.globalAlpha = glyph.isFallback ? 0.36 : inkOpacity;
      if (isBallpen && glyph.centerlinePaths && glyph.centerlinePaths.length > 0 && glyph.strokeWidth) {
        ctx.strokeStyle = color;
        ctx.lineWidth = glyph.strokeWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const svgPath of glyph.centerlinePaths) {
          if (svgPath && typeof Path2D !== 'undefined') {
            ctx.stroke(new Path2D(svgPath));
          }
        }
      } else {
        ctx.fillStyle = color;
        for (const svgPath of glyph.svgPaths) {
          if (svgPath && typeof Path2D !== 'undefined') {
            ctx.fill(new Path2D(svgPath));
          }
        }
      }
      ctx.restore();
    }
    if (line.underline) {
      drawHeadingUnderlineOnCanvas(ctx, line.underline);
    }
  }
}
