import {
  getPenPresetConfig,
  type HandwritingProfile,
  type HumanizerSettings,
  type OverlayBox,
  type WriterSettings,
} from '../types/handwriting';
import {
  A4_HEIGHT_PT,
  A4_WIDTH_PT,
  CORNELL_CUE_WIDTH_PT,
  CORNELL_HEADER_Y_PT,
  CORNELL_SUMMARY_HEIGHT_PT,
  DOT_GRID_SPACING_PT,
  GRID_CELL_SIZE_PT,
  PAGE_MARGIN_LEFT_PT,
  getPageDimensionsPt,
  getPaperPalette,
  layoutOverlayBox,
  type LayoutDocumentResult,
} from './layoutEngine';

type PdfLibModule = typeof import('pdf-lib');

async function loadPdfLib(): Promise<PdfLibModule> {
  return import('pdf-lib');
}

function hexToRgb(pdfLib: PdfLibModule, hex: string) {
  const cleaned = hex.trim().replace(/^#/, '');
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return pdfLib.rgb(5 / 255, 69 / 255, 141 / 255); // fallback #05458D
  }
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return pdfLib.rgb(r, g, b);
}

function fmtPdf(n: number): string {
  const r = Math.round(n * 10) / 10;
  if (Math.abs(r) < 0.05) return '0';
  return Number.isInteger(r) ? String(r) : r.toFixed(1).replace(/\.0$/, '');
}

const SVG_CMD_RE = /([MQZ])([^MQZ]*)/g;
const NUM_RE = /-?\d*\.?\d+/g;

/**
 * Converts compact M/Q/Z SVG paths directly into compact PDF vector operators
 * with 1-decimal precision. Short micro-chords (<= 2.5 pt, where quadratic
 * sagitta is sub-pixel even at high zoom) emit `l`; longer spans emit exact
 * quadratic-to-cubic Bezier `c` operators to keep large strokes silky smooth.
 */
function svgPathsToPdfOps(paths: string[]): string {
  const chunks: string[] = [];
  for (const pathStr of paths) {
    if (!pathStr) continue;
    let curX = 0;
    let curY = 0;
    SVG_CMD_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SVG_CMD_RE.exec(pathStr)) !== null) {
      const cmd = match[1];
      if (cmd === 'Z') {
        chunks.push('h');
        continue;
      }
      const nums = match[2].match(NUM_RE);
      if (!nums) continue;
      if (cmd === 'M' && nums.length >= 2) {
        curX = parseFloat(nums[0]);
        curY = parseFloat(nums[1]);
        chunks.push(`${fmtPdf(curX)} ${fmtPdf(curY)} m`);
      } else if (cmd === 'Q' && nums.length >= 4) {
        const qx = parseFloat(nums[0]);
        const qy = parseFloat(nums[1]);
        const x2 = parseFloat(nums[2]);
        const y2 = parseFloat(nums[3]);
        const dx = x2 - curX;
        const dy = y2 - curY;
        const chordSq = dx * dx + dy * dy;
        if (chordSq <= 6.25) {
          // Chord <= 2.5 pt: emit compact polygon vertex matching smooth outline
          chunks.push(`${fmtPdf(qx)} ${fmtPdf(qy)} l`);
        } else {
          const cp1x = curX + (2 / 3) * (qx - curX);
          const cp1y = curY + (2 / 3) * (qy - curY);
          const cp2x = x2 + (2 / 3) * (qx - x2);
          const cp2y = y2 + (2 / 3) * (qy - y2);
          chunks.push(
            `${fmtPdf(cp1x)} ${fmtPdf(cp1y)} ${fmtPdf(cp2x)} ${fmtPdf(cp2y)} ${fmtPdf(x2)} ${fmtPdf(y2)} c`
          );
        }
        curX = x2;
        curY = y2;
      }
    }
    chunks.push('f');
  }
  return chunks.join('\n');
}

function drawCompactSvgPaths(
  pdfDoc: import('pdf-lib').PDFDocument,
  page: import('pdf-lib').PDFPage,
  paths: string[],
  pageHeightPt: number,
  colorRgb: { r: number; g: number; b: number },
  opacity?: number
): void {
  if (paths.length === 0) return;

  const ops = svgPathsToPdfOps(paths);
  if (!ops) return;

  let gsLine = '';
  if (opacity !== undefined && opacity < 0.999) {
    const gsDict = pdfDoc.context.obj({
      Type: 'ExtGState',
      ca: Number(opacity.toFixed(2)),
      CA: Number(opacity.toFixed(2)),
    });
    const gsKey = page.node.newExtGState('GS', gsDict);
    gsLine = `${gsKey.toString()} gs\n`;
  }

  const r = colorRgb.r.toFixed(3).replace(/\.?0+$/, '') || '0';
  const g = colorRgb.g.toFixed(3).replace(/\.?0+$/, '') || '0';
  const b = colorRgb.b.toFixed(3).replace(/\.?0+$/, '') || '0';
  const content = `q\n1 0 0 -1 0 ${fmtPdf(pageHeightPt)} cm\n${gsLine}${r} ${g} ${b} rg\n${ops}\nQ\n`;
  const stream = pdfDoc.context.flateStream(content);
  const streamRef = pdfDoc.context.register(stream);
  page.node.addContentStream(streamRef);
}

const CENTERLINE_CMD_RE = /([ML])([^ML]*)/g;

function fmtPdfWidth(n: number): string {
  const r = Math.round(n * 100) / 100;
  if (Math.abs(r) < 0.01) return '0.5';
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Converts M/L vector centerline polylines into compact PDF stroked path operators
 * (m/l/S). Paired with `1 J 1 j` (round cap & round join) this guarantees zero
 * self-intersection artifacts or white pinholes on tight Thai loops at any zoom.
 */
function centerlinePathsToPdfOps(paths: string[]): string {
  const chunks: string[] = [];
  for (const pathStr of paths) {
    if (!pathStr) continue;
    let hasOps = false;
    CENTERLINE_CMD_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CENTERLINE_CMD_RE.exec(pathStr)) !== null) {
      const cmd = match[1];
      const nums = match[2].match(NUM_RE);
      if (!nums || nums.length < 2) continue;
      const x = fmtPdf(parseFloat(nums[0]));
      const y = fmtPdf(parseFloat(nums[1]));
      chunks.push(cmd === 'M' ? `${x} ${y} m` : `${x} ${y} l`);
      hasOps = true;
    }
    if (hasOps) {
      chunks.push('S');
    }
  }
  return chunks.join('\n');
}

interface CenterlineGroup {
  strokeWidth: number;
  paths: string[];
}

function groupCenterlinesByWidth(
  glyphs: Array<{
    isFallback: boolean;
    centerlinePaths?: string[];
    strokeWidth?: number;
  }>,
  isFallbackGroup: boolean
): CenterlineGroup[] {
  const map = new Map<string, CenterlineGroup>();
  for (const glyph of glyphs) {
    if (glyph.isFallback !== isFallbackGroup) continue;
    if (!glyph.centerlinePaths || glyph.centerlinePaths.length === 0 || !glyph.strokeWidth) continue;
    const key = fmtPdfWidth(glyph.strokeWidth);
    let group = map.get(key);
    if (!group) {
      group = { strokeWidth: Number(key), paths: [] };
      map.set(key, group);
    }
    for (const p of glyph.centerlinePaths) {
      if (p) group.paths.push(p);
    }
  }
  return Array.from(map.values());
}

function drawCompactCenterlinePaths(
  pdfDoc: import('pdf-lib').PDFDocument,
  page: import('pdf-lib').PDFPage,
  groups: CenterlineGroup[],
  pageHeightPt: number,
  colorRgb: { r: number; g: number; b: number },
  opacity?: number
): void {
  if (groups.length === 0) return;

  let gsLine = '';
  if (opacity !== undefined && opacity < 0.999) {
    const gsDict = pdfDoc.context.obj({
      Type: 'ExtGState',
      ca: Number(opacity.toFixed(2)),
      CA: Number(opacity.toFixed(2)),
    });
    const gsKey = page.node.newExtGState('GS', gsDict);
    gsLine = `${gsKey.toString()} gs\n`;
  }

  const r = colorRgb.r.toFixed(3).replace(/\.?0+$/, '') || '0';
  const g = colorRgb.g.toFixed(3).replace(/\.?0+$/, '') || '0';
  const b = colorRgb.b.toFixed(3).replace(/\.?0+$/, '') || '0';

  const bodyChunks: string[] = [];
  for (const group of groups) {
    const ops = centerlinePathsToPdfOps(group.paths);
    if (!ops) continue;
    bodyChunks.push(`${fmtPdfWidth(group.strokeWidth)} w\n${ops}`);
  }
  if (bodyChunks.length === 0) return;

  const content = `q\n1 0 0 -1 0 ${fmtPdf(pageHeightPt)} cm\n${gsLine}1 J\n1 j\n${r} ${g} ${b} RG\n${bodyChunks.join('\n')}\nQ\n`;
  const stream = pdfDoc.context.flateStream(content);
  const streamRef = pdfDoc.context.register(stream);
  page.node.addContentStream(streamRef);
}

function hexToRgbTuple(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.trim().replace(/^#/, '');
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return { r: 5 / 255, g: 69 / 255, b: 141 / 255 }; // fallback #05458D
  }
  return {
    r: parseInt(full.slice(0, 2), 16) / 255,
    g: parseInt(full.slice(2, 4), 16) / 255,
    b: parseInt(full.slice(4, 6), 16) / 255,
  };
}

/**
 * Generates a crisp multi-page A4 (595.28 x 841.89 pt) Vector PDF using lazy-loaded pdf-lib.
 * Glyph outlines are emitted into compact flate-compressed PDF vector content streams
 * with 1-decimal cubic Bezier coordinates so output stays well under 1 MB for 2-page Thai notes
 * while remaining razor-sharp at any zoom level in GoodNotes.
 */
export async function exportLayoutToVectorPdf(
  layout: LayoutDocumentResult,
  writerSettings: WriterSettings
): Promise<Uint8Array> {
  const pdfLib = await loadPdfLib();
  const { PDFDocument } = pdfLib;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle('Handwriting Studio Document');
  pdfDoc.setCreator('Handwriting Studio PWA');
  pdfDoc.setProducer('pdf-lib (Vector Paths)');

  const palette = getPaperPalette(writerSettings.paperTemplate);
  const bgColor = hexToRgb(pdfLib, palette.background);
  const lineColor = hexToRgb(pdfLib, palette.lineColor);
  const marginLineColor = hexToRgb(pdfLib, palette.marginLineColor);

  const fallbackDims = getPageDimensionsPt(writerSettings.pageOrientation ?? 'portrait');

  for (const layoutPage of layout.pages) {
    const pageWidthPt = layoutPage.widthPt || fallbackDims.widthPt;
    const pageHeightPt = layoutPage.heightPt || fallbackDims.heightPt;
    const page = pdfDoc.addPage([pageWidthPt, pageHeightPt]);

    // 1. Vector paper background fill
    page.drawRectangle({
      x: 0,
      y: 0,
      width: pageWidthPt,
      height: pageHeightPt,
      color: bgColor,
    });

    // 2. Dotted GoodNotes template (18 pt vector dots)
    if (palette.showDots) {
      const dotColor = hexToRgb(pdfLib, palette.dotColor ?? palette.lineColor);
      for (let yTop = DOT_GRID_SPACING_PT * 2; yTop <= pageHeightPt - DOT_GRID_SPACING_PT; yTop += DOT_GRID_SPACING_PT) {
        const pdfY = pageHeightPt - yTop;
        for (let x = DOT_GRID_SPACING_PT; x < pageWidthPt; x += DOT_GRID_SPACING_PT) {
          page.drawCircle({
            x,
            y: pdfY,
            size: 0.75,
            color: dotColor,
          });
        }
      }
    }

    // 3. Cornell Notes template (header line, cue divider, summary band, notes ruled lines)
    if (palette.isCornell) {
      const summaryTopYTop = pageHeightPt - CORNELL_SUMMARY_HEIGHT_PT;
      const headerPdfY = pageHeightPt - CORNELL_HEADER_Y_PT;
      const summaryPdfY = pageHeightPt - summaryTopYTop;

      // Top header divider
      page.drawLine({
        start: { x: 0, y: headerPdfY },
        end: { x: pageWidthPt, y: headerPdfY },
        thickness: 0.85,
        color: marginLineColor,
      });

      // Horizontal ruled lines strictly in the notes body (right of cue divider)
      for (const yTop of layoutPage.ruledLineYsPt) {
        if (yTop > CORNELL_HEADER_Y_PT && yTop < summaryTopYTop) {
          const pdfY = pageHeightPt - yTop;
          page.drawLine({
            start: { x: CORNELL_CUE_WIDTH_PT, y: pdfY },
            end: { x: pageWidthPt, y: pdfY },
            thickness: 0.65,
            color: lineColor,
          });
        }
      }

      // Cue column vertical divider
      page.drawLine({
        start: { x: CORNELL_CUE_WIDTH_PT, y: summaryPdfY },
        end: { x: CORNELL_CUE_WIDTH_PT, y: headerPdfY },
        thickness: 0.85,
        color: marginLineColor,
      });

      // Bottom summary divider
      page.drawLine({
        start: { x: 0, y: summaryPdfY },
        end: { x: pageWidthPt, y: summaryPdfY },
        thickness: 0.85,
        color: marginLineColor,
      });
    } else if (palette.showHorizontalLines) {
      // Vector horizontal ruled / grid lines (convert top-down y to PDF bottom-up y)
      const thickness = writerSettings.paperTemplate === 'grid' ? 0.45 : 0.65;
      for (const yTop of layoutPage.ruledLineYsPt) {
        const pdfY = pageHeightPt - yTop;
        page.drawLine({
          start: { x: 0, y: pdfY },
          end: { x: pageWidthPt, y: pdfY },
          thickness,
          color: lineColor,
        });
      }
    }

    // 4. Vector vertical grid lines
    if (palette.showVerticalLines) {
      for (let x = GRID_CELL_SIZE_PT; x < pageWidthPt; x += GRID_CELL_SIZE_PT) {
        page.drawLine({
          start: { x, y: 0 },
          end: { x, y: pageHeightPt },
          thickness: 0.45,
          color: lineColor,
        });
      }
    }

    // 5. GoodNotes-style vertical margin rule (double red line for yellow-legal)
    if (palette.showMarginLine) {
      page.drawLine({
        start: { x: PAGE_MARGIN_LEFT_PT - 10, y: 0 },
        end: { x: PAGE_MARGIN_LEFT_PT - 10, y: pageHeightPt },
        thickness: 0.8,
        color: marginLineColor,
      });
      if (palette.doubleMarginLine) {
        page.drawLine({
          start: { x: PAGE_MARGIN_LEFT_PT - 13, y: 0 },
          end: { x: PAGE_MARGIN_LEFT_PT - 13, y: pageHeightPt },
          thickness: 0.8,
          color: marginLineColor,
        });
      }
    }

    // 6. Batch same-style vector paths (round-capped stroked centerlines for ballpen, filled outlines for fountain/pencil)
    const penPresetConfig = getPenPresetConfig(writerSettings.penPreset);
    const inkRgb = hexToRgbTuple(writerSettings.inkColor);
    const fallbackRgb = { r: 0.58, g: 0.64, b: 0.72 };

    if (penPresetConfig.id === 'ballpen') {
      const pageGlyphs = layoutPage.lines.flatMap((line) => line.glyphs);
      const inkGroups = groupCenterlinesByWidth(pageGlyphs, false);
      const fallbackGroups = groupCenterlinesByWidth(pageGlyphs, true);
      if (inkGroups.length > 0 || fallbackGroups.length > 0) {
        drawCompactCenterlinePaths(pdfDoc, page, inkGroups, pageHeightPt, inkRgb, penPresetConfig.opacity);
        drawCompactCenterlinePaths(pdfDoc, page, fallbackGroups, pageHeightPt, fallbackRgb, 0.36);
      } else {
        const inkPathChunks: string[] = [];
        const fallbackPathChunks: string[] = [];
        for (const glyph of pageGlyphs) {
          const target = glyph.isFallback ? fallbackPathChunks : inkPathChunks;
          for (const svgPath of glyph.svgPaths) {
            if (svgPath) target.push(svgPath);
          }
        }
        drawCompactSvgPaths(pdfDoc, page, inkPathChunks, pageHeightPt, inkRgb, penPresetConfig.opacity);
        drawCompactSvgPaths(pdfDoc, page, fallbackPathChunks, pageHeightPt, fallbackRgb, 0.36);
      }
    } else {
      const inkPathChunks: string[] = [];
      const fallbackPathChunks: string[] = [];
      for (const line of layoutPage.lines) {
        for (const glyph of line.glyphs) {
          const target = glyph.isFallback ? fallbackPathChunks : inkPathChunks;
          for (const svgPath of glyph.svgPaths) {
            if (svgPath) target.push(svgPath);
          }
        }
      }

      drawCompactSvgPaths(
        pdfDoc,
        page,
        inkPathChunks,
        pageHeightPt,
        inkRgb,
        penPresetConfig.opacity
      );
      drawCompactSvgPaths(
        pdfDoc,
        page,
        fallbackPathChunks,
        pageHeightPt,
        fallbackRgb,
        0.36
      );
    }

    // 7. Heading red underlines (#C60708) — organic seeded polyline matching Canvas & PNG
    for (const line of layoutPage.lines) {
      if (!line.underline) continue;
      const ul = line.underline;
      if (ul.points && ul.points.length >= 2) {
        const rgb = hexToRgbTuple(ul.color);
        const r = rgb.r.toFixed(3).replace(/\.?0+$/, '') || '0';
        const g = rgb.g.toFixed(3).replace(/\.?0+$/, '') || '0';
        const b = rgb.b.toFixed(3).replace(/\.?0+$/, '') || '0';
        const segOps: string[] = [];
        for (let i = 0; i < ul.points.length; i++) {
          const pt = ul.points[i];
          const op = i === 0 ? 'm' : 'l';
          segOps.push(`${fmtPdf(pt.xPt)} ${fmtPdf(pt.yPt)} ${op}`);
        }
        segOps.push('S');
        const content = `q\n1 0 0 -1 0 ${fmtPdf(pageHeightPt)} cm\n1 J\n1 j\n${fmtPdfWidth(ul.thicknessPt)} w\n${r} ${g} ${b} RG\n${segOps.join('\n')}\nQ\n`;
        const stream = pdfDoc.context.flateStream(content);
        const streamRef = pdfDoc.context.register(stream);
        page.node.addContentStream(streamRef);
      } else {
        const pdfY = pageHeightPt - ul.yPt;
        page.drawLine({
          start: { x: ul.startXPt, y: pdfY },
          end: { x: ul.endXPt, y: pdfY },
          thickness: ul.thicknessPt,
          color: hexToRgb(pdfLib, ul.color),
          lineCap: pdfLib.LineCapStyle.Round,
        });
      }
    }
  }

  return pdfDoc.save({ useObjectStreams: true });
}

/**
 * Generates a clean 2-page A4 sample worksheet PDF client-side via lazy-loaded pdf-lib
 * so users and automated tests can immediately test PDF Overlay mode.
 */
export async function generateSampleWorksheetPdf(): Promise<Uint8Array> {
  const pdfLib = await loadPdfLib();
  const { PDFDocument, StandardFonts, rgb } = pdfLib;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle('Sample Worksheet - Handwriting Studio');
  pdfDoc.setCreator('Handwriting Studio PWA');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const navy = rgb(0.102, 0.235, 0.545);
  const slate = rgb(0.22, 0.27, 0.34);
  const muted = rgb(0.45, 0.5, 0.58);
  const ruleLine = rgb(0.81, 0.85, 0.91);
  const boxBorder = rgb(0.75, 0.8, 0.88);
  const lightBg = rgb(0.97, 0.98, 1);

  const drawQuestionBlock = (
    page: ReturnType<typeof pdfDoc.addPage>,
    yTop: number,
    num: string,
    prompt: string,
    lineCount: number
  ) => {
    const startY = A4_HEIGHT_PT - yTop;
    page.drawText(`${num}. ${prompt}`, {
      x: 48,
      y: startY,
      size: 12,
      font: fontBold,
      color: slate,
    });

    const boxTopY = yTop + 14;
    const lineSpacing = 28;
    const boxHeight = lineCount * lineSpacing + 14;

    page.drawRectangle({
      x: 48,
      y: A4_HEIGHT_PT - (boxTopY + boxHeight),
      width: A4_WIDTH_PT - 96,
      height: boxHeight,
      color: lightBg,
      borderColor: boxBorder,
      borderWidth: 0.75,
    });

    for (let i = 1; i <= lineCount; i++) {
      const lineY = A4_HEIGHT_PT - (boxTopY + i * lineSpacing);
      page.drawLine({
        start: { x: 60, y: lineY },
        end: { x: A4_WIDTH_PT - 60, y: lineY },
        thickness: 0.6,
        color: ruleLine,
      });
    }
  };

  // Page 1
  const p1 = pdfDoc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
  p1.drawRectangle({ x: 0, y: 0, width: A4_WIDTH_PT, height: A4_HEIGHT_PT, color: rgb(1, 1, 1) });
  p1.drawRectangle({ x: 0, y: A4_HEIGHT_PT - 76, width: A4_WIDTH_PT, height: 76, color: navy });
  p1.drawText('SAMPLE WORKSHEET (PDF OVERLAY DEMO)', {
    x: 48,
    y: A4_HEIGHT_PT - 38,
    size: 16,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  p1.drawText('Handwriting Studio  |  Page 1 of 2  |  Name: ____________________   Date: ____________', {
    x: 48,
    y: A4_HEIGHT_PT - 58,
    size: 9.5,
    font: fontRegular,
    color: rgb(0.86, 0.9, 0.98),
  });

  drawQuestionBlock(p1, 118, '1', 'Write a short summary of today\'s lesson (Thai or English):', 6);
  drawQuestionBlock(p1, 355, '2', 'List 3 key concepts you want to remember for the quiz:', 5);
  drawQuestionBlock(p1, 560, '3', 'Reflection / Notes for teacher review:', 6);

  p1.drawText('Handwriting Studio Demo Worksheet  -  Page 1 / 2', {
    x: A4_WIDTH_PT / 2 - 110,
    y: 26,
    size: 9,
    font: fontRegular,
    color: muted,
  });

  // Page 2
  const p2 = pdfDoc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
  p2.drawRectangle({ x: 0, y: 0, width: A4_WIDTH_PT, height: A4_HEIGHT_PT, color: rgb(1, 1, 1) });
  p2.drawRectangle({ x: 0, y: A4_HEIGHT_PT - 56, width: A4_WIDTH_PT, height: 56, color: navy });
  p2.drawText('SAMPLE WORKSHEET - PAGE 2 (PRACTICE & ANSWERS)', {
    x: 48,
    y: A4_HEIGHT_PT - 34,
    size: 14,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  drawQuestionBlock(p2, 98, '4', 'Practice stacked Thai vowels and tones (e.g. thi, khuen, nam, pin):', 7);
  drawQuestionBlock(p2, 360, '5', 'Show your solution steps or short answer below:', 8);

  p2.drawText('Handwriting Studio Demo Worksheet  -  Page 2 / 2', {
    x: A4_WIDTH_PT / 2 - 110,
    y: 26,
    size: 9,
    font: fontRegular,
    color: muted,
  });

  return pdfDoc.save({ useObjectStreams: true });
}

/**
 * Loads an existing PDF untouched and overlays every OverlayBox's vector SVG handwriting
 * paths onto its target pageIndex at exact PDF point coordinates.
 */
export async function exportOverlayToVectorPdf(
  pdfBytes: Uint8Array,
  boxes: OverlayBox[],
  profile: HandwritingProfile,
  humanizerSettings: HumanizerSettings
): Promise<Uint8Array> {
  const pdfLib = await loadPdfLib();
  const { PDFDocument } = pdfLib;
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pages = pdfDoc.getPages();
  const fallbackRgb = { r: 0.58, g: 0.64, b: 0.72 };
  const wrappedPages = new Set<number>();

  for (const box of boxes) {
    if (box.pageIndex < 0 || box.pageIndex >= pages.length) continue;
    if (!box.text.trim()) continue;

    const page = pages[box.pageIndex];
    if (!wrappedPages.has(box.pageIndex)) {
      const qRef = pdfDoc.context.register(pdfDoc.context.flateStream('q\n'));
      const QRef = pdfDoc.context.register(pdfDoc.context.flateStream('\nQ\n'));
      page.node.wrapContentStreams(qRef, QRef);
      wrappedPages.add(box.pageIndex);
    }
    const { height: pageHeightPt } = page.getSize();
    const layout = layoutOverlayBox(box, profile, humanizerSettings);

    const boxPresetConfig = getPenPresetConfig(box.penPreset);
    const inkRgb = hexToRgbTuple(box.inkColor);

    if (boxPresetConfig.id === 'ballpen') {
      const inkGroups = groupCenterlinesByWidth(layout.glyphs, false);
      const fallbackGroups = groupCenterlinesByWidth(layout.glyphs, true);
      if (inkGroups.length > 0 || fallbackGroups.length > 0) {
        drawCompactCenterlinePaths(pdfDoc, page, inkGroups, pageHeightPt, inkRgb, boxPresetConfig.opacity);
        drawCompactCenterlinePaths(pdfDoc, page, fallbackGroups, pageHeightPt, fallbackRgb, 0.36);
        continue;
      }
    }

    const inkPaths: string[] = [];
    const fallbackPaths: string[] = [];
    for (const glyph of layout.glyphs) {
      const target = glyph.isFallback ? fallbackPaths : inkPaths;
      for (const svgPath of glyph.svgPaths) {
        if (svgPath) target.push(svgPath);
      }
    }

    drawCompactSvgPaths(
      pdfDoc,
      page,
      inkPaths,
      pageHeightPt,
      inkRgb,
      boxPresetConfig.opacity
    );
    drawCompactSvgPaths(pdfDoc, page, fallbackPaths, pageHeightPt, fallbackRgb, 0.36);
  }

  return pdfDoc.save({ useObjectStreams: true });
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
