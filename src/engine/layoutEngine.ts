import { COMBINING_MARKS, NIKHAHIT } from '../data/characterPacks';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  type GlyphVariation,
  type HandwritingProfile,
  type HumanizerSettings,
  type OverlayBox,
  type PageOrientation,
  type PaperTemplate,
  type PenPreset,
  type StrokePoint,
  type WriterSettings,
} from '../types/handwriting';
import {
  SlantMomentumTracker,
  VariationPicker,
  applyMicroMorph,
  clamp,
  computeBaselineDrift,
  computeGlyphJitter,
  computeMarginAndSlopeDrift,
  createSeededRng,
} from './humanizer';
import {
  extractNikhahitVariation,
  getFallbackGlyphVariation,
  getSvgPathFromStroke,
  isKnownPackChar,
  renderStrokeOutline,
} from './strokeUtils';
import {
  getOpticalKerning,
  sanitizeInputText,
  shapeCluster,
  wrapParagraphClustersWithMeta,
  type GlyphMetrics,
  type ThaiCluster,
} from './thaiShaper';

export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;
export const PAGE_MARGIN_TOP_PT = 64;
export const PAGE_MARGIN_BOTTOM_PT = 56;
export const PAGE_MARGIN_LEFT_PT = 52;
export const PAGE_MARGIN_LEFT_NATURAL_PT = 36;
export const PAGE_MARGIN_RIGHT_PT = 48;
export const PAGE_MARGIN_RIGHT_NATURAL_PT = 18;
export const PAGE_RIGHT_HARD_CLAMP_PT = 12;
export const GRID_CELL_SIZE_PT = 18;
export const DOT_GRID_SPACING_PT = 18;
export const CORNELL_CUE_WIDTH_PT = 132;
export const CORNELL_BODY_MARGIN_LEFT_PT = CORNELL_CUE_WIDTH_PT + 16; // 148 pt
export const CORNELL_HEADER_Y_PT = 64;
export const CORNELL_SUMMARY_HEIGHT_PT = 104;
export const CONTENT_WIDTH_PT = A4_WIDTH_PT - PAGE_MARGIN_LEFT_PT - PAGE_MARGIN_RIGHT_PT;
export const HEADING_SCALE = 1.16;
export const HEADING_PEN_WIDTH_SCALE = 1.28;
export const HEADING_UNDERLINE_COLOR = '#C60708';

/**
 * Deterministic per-line right-edge jitter in PDF points, seeded from
 * humanizer.seed + pageIndex * 1000 + lineIndex.
 * - Paper mode: tight organic [-2 pt, +8 pt]
 * - Overlay mode: strictly <= 0 pt ([-6 pt, 0 pt]) so text never overflows the box
 */
export function computeLineRightEdgeJitterPt(
  seed: number,
  pageIndex: number,
  lineIndex: number,
  naturalWrap: boolean,
  mode: 'paper' | 'overlay' = 'paper'
): number {
  if (!naturalWrap) return 0;
  const lineSeed = (seed + pageIndex * 1000 + lineIndex) >>> 0;
  const lineRng = createSeededRng(lineSeed);
  const t = lineRng();
  if (mode === 'overlay') {
    return Number((-6 * t).toFixed(2));
  }
  return Number((-2 + 10 * t).toFixed(2));
}

export function getPageDimensionsPt(orientation: PageOrientation = 'portrait'): {
  widthPt: number;
  heightPt: number;
} {
  return orientation === 'landscape'
    ? { widthPt: A4_HEIGHT_PT, heightPt: A4_WIDTH_PT }
    : { widthPt: A4_WIDTH_PT, heightPt: A4_HEIGHT_PT };
}

export interface PlacedStrokePath {
  svgPath: string;
  char: string;
  isFallback: boolean;
  opacity: number;
  variationIndex: number;
}

export interface RenderedGlyphPlacement {
  char: string;
  xPt: number;
  baselineYPt: number;
  rotationDeg: number;
  sizeScale: number;
  scaleX?: number;
  scaleY?: number;
  shearX?: number;
  strokeWidthScale?: number;
  variationIndex: number;
  isFallback: boolean;
  svgPaths: string[];
  centerlinePaths?: string[];
  strokeWidth?: number;
  role: 'base' | 'lower' | 'upper' | 'tone' | 'following' | 'extra';
}

export interface UnderlinePoint {
  xPt: number;
  yPt: number;
}

export interface LayoutLineUnderline {
  startXPt: number;
  endXPt: number;
  yPt: number;
  color: string;
  thicknessPt: number;
  points?: UnderlinePoint[];
}

/**
 * Generates a deterministic, seeded hand-drawn polyline (6–10 control points)
 * for `#` red heading underlines with subtle vertical wave (±0.6 pt), gentle
 * overall slope (±0.4 pt), and natural left/right overshoot (-1 pt to +3 pt).
 */
export function buildOrganicUnderlinePoints(
  startXPt: number,
  endXPt: number,
  yPt: number,
  seed: number
): UnderlinePoint[] {
  const rng = createSeededRng(seed >>> 0);
  const leftOvershoot = -1 + rng() * 4;
  const rightOvershoot = -1 + rng() * 4;
  const x0 = startXPt - leftOvershoot;
  const x1 = Math.max(x0 + 8, endXPt + rightOvershoot);

  const count = 6 + Math.floor(rng() * 5); // 6..10 points inclusive
  const slopeSpan = (rng() * 2 - 1) * 0.4; // overall slope within ±0.4 pt
  const phase = rng() * Math.PI * 2;
  const freq = 0.75 + rng() * 1.1;
  const waveAmp = 0.25 + rng() * 0.27; // subtle wave well within ±0.6 pt

  const points: UnderlinePoint[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const x = x0 + (x1 - x0) * t;
    const slopeY = slopeSpan * (t - 0.5);
    const waveY = Math.sin(t * Math.PI * 2 * freq + phase) * waveAmp;
    const micro = (rng() * 2 - 1) * 0.06;
    const dy = clamp(slopeY + waveY + micro, -0.78, 0.78);
    points.push({
      xPt: Number(x.toFixed(2)),
      yPt: Number((yPt + dy).toFixed(2)),
    });
  }
  return points;
}

export interface LayoutClusterSpan {
  start: number; // UTF-16 offset in sanitized input text
  end: number;
  xPt: number;
  advancePt: number;
}

export interface LayoutLine {
  lineIndex: number;
  baselineYPt: number;
  glyphs: RenderedGlyphPlacement[];
  isHeading?: boolean;
  underline?: LayoutLineUnderline;
  sourceStart?: number;
  sourceEnd?: number;
  sourceText?: string;
  advanceScale?: number;
  clusterSpans?: LayoutClusterSpan[];
}

export interface LayoutPage {
  pageIndex: number; // 0-based
  pageNumber: number; // 1-based
  widthPt: number;
  heightPt: number;
  lines: LayoutLine[];
  ruledLineYsPt: number[];
}

export interface LayoutDocumentResult {
  pages: LayoutPage[];
  pageCount: number;
  pageWidthPt: number;
  pageHeightPt: number;
  orientation: PageOrientation;
  missingChars: string[];
  skippedUnsupportedChars?: string[];
  totalGlyphs: number;
  paperLineSpacingPt: number;
}

export interface PaperPalette {
  background: string;
  lineColor: string;
  marginLineColor: string;
  showHorizontalLines: boolean;
  showVerticalLines: boolean;
  showMarginLine: boolean;
  showDots?: boolean;
  dotColor?: string;
  doubleMarginLine?: boolean;
  isCornell?: boolean;
}

export function getPaperPalette(template: PaperTemplate): PaperPalette {
  switch (template) {
    case 'lined-cream':
      return {
        background: '#FBF8F1',
        lineColor: '#CFD8E8',
        marginLineColor: '#E5B4B4',
        showHorizontalLines: true,
        showVerticalLines: false,
        showMarginLine: false,
      };
    case 'lined-white':
      return {
        background: '#FFFFFF',
        lineColor: '#D4DFEE',
        marginLineColor: '#E8B8B8',
        showHorizontalLines: true,
        showVerticalLines: false,
        showMarginLine: false,
      };
    case 'dotted':
      return {
        background: '#FCFBF8',
        lineColor: '#B8C4D8',
        marginLineColor: '#B8C4D8',
        showHorizontalLines: false,
        showVerticalLines: false,
        showMarginLine: false,
        showDots: true,
        dotColor: '#B8C4D8',
      };
    case 'grid':
      return {
        background: '#FCFBF8',
        lineColor: '#DCE4F0',
        marginLineColor: '#DCE4F0',
        showHorizontalLines: true,
        showVerticalLines: true,
        showMarginLine: false,
      };
    case 'cornell':
      return {
        background: '#FFFFFF',
        lineColor: '#D4DFEE',
        marginLineColor: '#DF8B8B',
        showHorizontalLines: true,
        showVerticalLines: false,
        showMarginLine: false,
        isCornell: true,
      };
    case 'yellow-legal':
      return {
        background: '#FFF9DB',
        lineColor: '#9AB2CC',
        marginLineColor: '#D96B6B',
        showHorizontalLines: true,
        showVerticalLines: false,
        showMarginLine: false,
        doubleMarginLine: false,
      };
    case 'blank':
      return {
        background: '#FFFFFF',
        lineColor: '#FFFFFF',
        marginLineColor: '#FFFFFF',
        showHorizontalLines: false,
        showVerticalLines: false,
        showMarginLine: false,
      };
  }
}

export function computeRuledLineYs(
  template: PaperTemplate,
  lineHeightPt: number,
  pageHeightPt: number = A4_HEIGHT_PT
): { ys: number[]; spacing: number } {
  const spacing =
    template === 'grid' || template === 'dotted'
      ? Math.max(16, Math.round(lineHeightPt / GRID_CELL_SIZE_PT) * GRID_CELL_SIZE_PT || GRID_CELL_SIZE_PT)
      : Math.max(16, lineHeightPt);

  const ys: number[] = [];
  if (template === 'grid' || template === 'dotted') {
    const step = template === 'dotted' ? DOT_GRID_SPACING_PT : GRID_CELL_SIZE_PT;
    for (let y = step * 2; y <= pageHeightPt - step; y += step) {
      ys.push(Number(y.toFixed(2)));
    }
    return { ys, spacing };
  }

  if (template === 'cornell') {
    const maxNotesY = pageHeightPt - CORNELL_SUMMARY_HEIGHT_PT - 4;
    for (let y = CORNELL_HEADER_Y_PT + spacing; y <= maxNotesY; y += spacing) {
      ys.push(Number(y.toFixed(2)));
    }
    return { ys, spacing };
  }

  for (let y = PAGE_MARGIN_TOP_PT; y <= pageHeightPt - PAGE_MARGIN_BOTTOM_PT; y += spacing) {
    ys.push(Number(y.toFixed(2)));
  }
  return { ys, spacing };
}

function isRenderableInProfile(char: string, profile: HandwritingProfile): boolean {
  if (char === ' ' || char === '\t' || char === '\n') return true;
  if (profile.glyphs[char] && profile.glyphs[char].length > 0) return true;
  return isKnownPackChar(char);
}

function getMetricsForChar(
  profile: HandwritingProfile,
  char: string,
  missingSet: Set<string>,
  skippedSet?: Set<string>
): GlyphMetrics {
  if (char === ' ' || char === '\t') {
    return {
      bounds: { minX: 0, minY: 0, maxX: char === '\t' ? 1.4 : 0.44, maxY: 0, width: char === '\t' ? 1.4 : 0.44, height: 0 },
      advanceWidth: char === '\t' ? 1.4 : 0.44,
    };
  }

  if (char === NIKHAHIT) {
    const nikhahit = extractNikhahitVariation(profile);
    if (nikhahit.isFallback) missingSet.add(NIKHAHIT);
    return {
      bounds: nikhahit.variation.bounds,
      advanceWidth: 0,
    };
  }

  const vars = profile.glyphs[char];
  if (vars && vars.length > 0) {
    // Use first variation metrics for stable word wrapping estimates
    return {
      bounds: vars[0].bounds,
      advanceWidth: vars[0].advanceWidth,
    };
  }

  if (!isKnownPackChar(char)) {
    skippedSet?.add(char);
    return {
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      advanceWidth: 0,
    };
  }

  missingSet.add(char);
  const fallback = getFallbackGlyphVariation(char);
  return {
    bounds: fallback.bounds,
    advanceWidth: fallback.advanceWidth,
  };
}

function transformPointsToPage(
  strokes: StrokePoint[][],
  originXPt: number,
  baselineYPt: number,
  xHeightPt: number,
  scaleX: number,
  scaleY: number,
  shearX: number,
  rotationDeg: number,
  pivotXNorm: number,
  pivotYNorm: number
): StrokePoint[][] {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const effScaleX = xHeightPt * scaleX;
  const effScaleY = xHeightPt * scaleY;

  return strokes.map((stroke) =>
    stroke.map(([nx, ny, p]) => {
      const lx = (nx - pivotXNorm) * effScaleX;
      const ly = (ny - pivotYNorm) * effScaleY;
      const sx = lx + ly * shearX;
      const rx = sx * cos - ly * sin;
      const ry = sx * sin + ly * cos;
      return [
        originXPt + pivotXNorm * xHeightPt + rx,
        baselineYPt + pivotYNorm * xHeightPt + ry,
        p,
      ] as StrokePoint;
    })
  );
}

export const CENTERLINE_SIMPLIFY_TOLERANCE_PT = 0.06;

function fmtCenterlineCoord(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 100) / 100;
  if (Math.abs(r) < 0.005) return '0';
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/\.?0+$/, '');
}

function pointToSegmentDistSqPt(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-8) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function simplifyPolylineRdp(
  points: StrokePoint[],
  tolerancePt: number = CENTERLINE_SIMPLIFY_TOLERANCE_PT
): StrokePoint[] {
  if (points.length <= 2) return points;
  const tolSq = tolerancePt * tolerancePt;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const [ax, ay] = points[start];
    const [bx, by] = points[end];
    let maxDistSq = -1;
    let splitIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const dSq = pointToSegmentDistSqPt(points[i][0], points[i][1], ax, ay, bx, by);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        splitIdx = i;
      }
    }
    if (maxDistSq > tolSq && splitIdx !== -1) {
      keep[splitIdx] = 1;
      stack.push([start, splitIdx], [splitIdx, end]);
    }
  }

  const out: StrokePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

function buildCenterlineSvgPath(
  stroke: StrokePoint[],
  tolerancePt: number = CENTERLINE_SIMPLIFY_TOLERANCE_PT
): string {
  if (stroke.length === 0) return '';
  if (stroke.length === 1) {
    const x = fmtCenterlineCoord(stroke[0][0]);
    const y = fmtCenterlineCoord(stroke[0][1]);
    return `M${x} ${y}L${x} ${y}`;
  }
  const simplified = simplifyPolylineRdp(stroke, tolerancePt);
  let d = `M${fmtCenterlineCoord(simplified[0][0])} ${fmtCenterlineCoord(simplified[0][1])}`;
  for (let i = 1; i < simplified.length; i++) {
    d += `L${fmtCenterlineCoord(simplified[i][0])} ${fmtCenterlineCoord(simplified[i][1])}`;
  }
  return d;
}

interface BuiltGlyphPaths {
  svgPaths: string[];
  centerlinePaths?: string[];
  strokeWidth?: number;
}

function buildPathsForVariation(
  variation: GlyphVariation,
  originXPt: number,
  baselineYPt: number,
  xHeightPt: number,
  penWidthPt: number,
  scaleX: number,
  scaleY: number,
  shearX: number,
  strokeWidthScale: number,
  rotationDeg: number,
  role: RenderedGlyphPlacement['role'],
  penPreset?: PenPreset,
  microMorphSeed?: number,
  microMorphPercent?: number
): BuiltGlyphPaths {
  const pivotX = variation.bounds.minX + variation.bounds.width * 0.5;
  const pivotY = variation.bounds.minY + variation.bounds.height * 0.5;
  const morphedStrokes =
    microMorphSeed !== undefined
      ? applyMicroMorph(variation.strokes, microMorphSeed, microMorphPercent)
      : variation.strokes;
  const transformed = transformPointsToPage(
    morphedStrokes,
    originXPt,
    baselineYPt,
    xHeightPt,
    scaleX,
    scaleY,
    shearX,
    rotationDeg,
    pivotX,
    pivotY
  );

  // Slightly finer stroke width on small Thai combining marks keeps stacked tone marks crisp;
  // multiply by per-glyph strokeWidthScale ([0.94, 1.06]) for Humanizer v3 organic weight variation.
  const baseStrokeSize =
    role === 'upper' || role === 'tone' || role === 'lower' || role === 'extra'
      ? Math.max(0.85, penWidthPt * 0.88)
      : Math.max(1.0, penWidthPt);
  const strokeSize = Math.max(0.5, baseStrokeSize * clamp(strokeWidthScale, 0.94, 1.06));

  // TASK-009: Ball pen uses true round-capped/round-joined vector centerlines (zero pinholes/gaps)
  if ((penPreset ?? 'ballpen') === 'ballpen') {
    const centerlinePaths: string[] = [];
    for (const stroke of transformed) {
      const path = buildCenterlineSvgPath(stroke, CENTERLINE_SIMPLIFY_TOLERANCE_PT);
      if (path) {
        centerlinePaths.push(path);
      }
    }
    return {
      svgPaths: [],
      centerlinePaths,
      strokeWidth: Number(strokeSize.toFixed(3)),
    };
  }

  const paths: string[] = [];
  for (const stroke of transformed) {
    const outline = renderStrokeOutline(stroke, strokeSize, penPreset);
    const svgPath = getSvgPathFromStroke(outline);
    if (svgPath) {
      paths.push(svgPath);
    }
  }
  return { svgPaths: paths };
}

function resolveVariationForChar(
  char: string,
  profile: HandwritingProfile,
  picker: VariationPicker,
  rng: () => number
): { variation: GlyphVariation; variationIndex: number; isFallback: boolean } {
  if (char === NIKHAHIT) {
    const extracted = extractNikhahitVariation(profile);
    const direct = profile.glyphs[NIKHAHIT];
    if (direct && direct.length > 0) {
      const idx = picker.pick(NIKHAHIT, direct.length, rng);
      return { variation: direct[idx], variationIndex: idx, isFallback: false };
    }
    return { variation: extracted.variation, variationIndex: 0, isFallback: extracted.isFallback };
  }

  const vars = profile.glyphs[char];
  if (vars && vars.length > 0) {
    const idx = picker.pick(char, vars.length, rng);
    return { variation: vars[idx], variationIndex: idx, isFallback: false };
  }

  return {
    variation: getFallbackGlyphVariation(char),
    variationIndex: 0,
    isFallback: true,
  };
}

export function layoutDocument(
  text: string,
  profile: HandwritingProfile,
  writerSettings: WriterSettings,
  humanizerSettings: HumanizerSettings
): LayoutDocumentResult {
  const rng = createSeededRng(humanizerSettings.seed);
  const picker = new VariationPicker();
  const slantTracker = new SlantMomentumTracker();
  const missingSet = new Set<string>();
  const skippedUnsupportedSet = new Set<string>();
  const kerningEnabled =
    humanizerSettings.opticalKerning ?? DEFAULT_HUMANIZER_SETTINGS.opticalKerning ?? true;
  const microMorphPercent =
    humanizerSettings.microMorph ?? DEFAULT_HUMANIZER_SETTINGS.microMorph ?? 55;
  const orientation: PageOrientation = writerSettings.pageOrientation ?? 'portrait';
  const { widthPt: pageWidthPt, heightPt: pageHeightPt } = getPageDimensionsPt(orientation);
  const letterSpacingPct = writerSettings.letterSpacing ?? DEFAULT_WRITER_SETTINGS.letterSpacing ?? 10;
  const letterSpacingRatio = letterSpacingPct / 100;
  const toneHeightOffsetPct =
    writerSettings.toneHeightOffset ?? DEFAULT_WRITER_SETTINGS.toneHeightOffset ?? 0;
  const toneHeightOffsetRatio = toneHeightOffsetPct / 100;

  const isCornell = writerSettings.paperTemplate === 'cornell';
  const naturalWrap = writerSettings.naturalWrap !== false;
  const effectiveRightMarginPt = naturalWrap ? PAGE_MARGIN_RIGHT_NATURAL_PT : PAGE_MARGIN_RIGHT_PT;
  const bodyMarginLeftPt = isCornell
    ? CORNELL_BODY_MARGIN_LEFT_PT
    : naturalWrap
      ? PAGE_MARGIN_LEFT_NATURAL_PT
      : PAGE_MARGIN_LEFT_PT;
  const contentWidthPt = Math.max(120, pageWidthPt - bodyMarginLeftPt - effectiveRightMarginPt);
  const hardRightLimitPt = pageWidthPt - PAGE_RIGHT_HARD_CLAMP_PT;

  // Visual x-height scales comfortably with writer fontSize (default 18 -> ~10.8pt x-height)
  const xHeightPt = Math.max(6, writerSettings.fontSize * 0.6);
  const penWidthPt = Math.max(0.6, writerSettings.penWidth * (writerSettings.fontSize / 16));
  const { ys: ruledLineYsPt, spacing: paperLineSpacingPt } = computeRuledLineYs(
    writerSettings.paperTemplate,
    writerSettings.lineHeight,
    pageHeightPt
  );

  const lineStepPt = writerSettings.snapToLines
    ? paperLineSpacingPt
    : Math.max(writerSettings.fontSize * 1.15, writerSettings.lineHeight);

  const startBaselinePt = writerSettings.snapToLines
    ? writerSettings.paperTemplate === 'grid' || writerSettings.paperTemplate === 'dotted'
      ? GRID_CELL_SIZE_PT * 4
      : ruledLineYsPt[0] ?? (isCornell ? CORNELL_HEADER_Y_PT + lineStepPt : PAGE_MARGIN_TOP_PT)
    : isCornell
      ? CORNELL_HEADER_Y_PT + lineStepPt
      : PAGE_MARGIN_TOP_PT;

  const maxBaselinePt = isCornell
    ? pageHeightPt - CORNELL_SUMMARY_HEIGHT_PT - 8
    : pageHeightPt - PAGE_MARGIN_BOTTOM_PT;

  const metricsGetter = (ch: string) =>
    getMetricsForChar(profile, ch, missingSet, skippedUnsupportedSet);
  const measureCluster = (cluster: ThaiCluster) => {
    const isWhitespace = cluster.base === ' ' || cluster.base === '\t';
    const isCombiningOnly = COMBINING_MARKS.has(cluster.base) && !cluster.followingVowel;
    const baseAdv = shapeCluster(cluster, metricsGetter).advanceWidth;
    if (isWhitespace || isCombiningOnly) return baseAdv;
    return Math.max(0.05, baseAdv + letterSpacingRatio);
  };
  const clusterKerning = (prev: ThaiCluster, next: ThaiCluster) =>
    getOpticalKerning(prev.base, next.base, kerningEnabled);

  const pages: LayoutPage[] = [];
  let currentPage: LayoutPage = {
    pageIndex: 0,
    pageNumber: 1,
    widthPt: pageWidthPt,
    heightPt: pageHeightPt,
    lines: [],
    ruledLineYsPt,
  };
  pages.push(currentPage);

  let currentBaselinePt = startBaselinePt;
  let globalLineIndex = 0;
  let totalGlyphs = 0;

  const advanceLine = () => {
    currentBaselinePt += lineStepPt;
    if (currentBaselinePt > maxBaselinePt + 0.5) {
      currentPage = {
        pageIndex: pages.length,
        pageNumber: pages.length + 1,
        widthPt: pageWidthPt,
        heightPt: pageHeightPt,
        lines: [],
        ruledLineYsPt,
      };
      pages.push(currentPage);
      currentBaselinePt = startBaselinePt;
    }
    globalLineIndex += 1;
  };

  const sanitizedText = sanitizeInputText(text);
  const paragraphs = sanitizedText.split('\n');
  let paragraphStartOffset = 0;
  let pendingPageBreak = false;

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const rawParagraph = paragraphs[pIdx];
    const currentParagraphStart = paragraphStartOffset;
    paragraphStartOffset += rawParagraph.length + 1; // +1 for '\n'

    // TASK-013: Explicit manual page break (`---` on its own line)
    if (/^-{3,}$/.test(rawParagraph.trim())) {
      slantTracker.decayLineBreak();
      if (currentPage.lines.length > 0) {
        pendingPageBreak = true;
      }
      continue;
    }

    const headingMatch = rawParagraph.match(/^(\s*#+\s*)(.*)$/);
    const isHeading = Boolean(headingMatch);
    const headingPrefixLen = headingMatch ? headingMatch[1].length : 0;
    const paragraph = headingMatch ? headingMatch[2] : rawParagraph;

    if (paragraph.trim().length === 0) {
      slantTracker.decayLineBreak();
      // Do not consume a blank ruled line right after a manual page break
      if (pendingPageBreak) {
        continue;
      }
      advanceLine();
      continue;
    }

    if (pendingPageBreak) {
      currentPage = {
        pageIndex: pages.length,
        pageNumber: pages.length + 1,
        widthPt: pageWidthPt,
        heightPt: pageHeightPt,
        lines: [],
        ruledLineYsPt,
      };
      pages.push(currentPage);
      currentBaselinePt = startBaselinePt;
      pendingPageBreak = false;
    }

    const lineXHeightPt = isHeading ? xHeightPt * HEADING_SCALE : xHeightPt;
    const linePenWidthPt = isHeading ? penWidthPt * HEADING_PEN_WIDTH_SCALE : penWidthPt;
    const lineLetterSpacingPt = letterSpacingRatio * lineXHeightPt;
    const baseLineMaxWidthPt = Math.min(contentWidthPt, hardRightLimitPt - bodyMarginLeftPt);
    const lineMaxWidthXHeight = baseLineMaxWidthPt / lineXHeightPt;

    const lineMaxWidthFn = (localLineIdx: number) => {
      const jitterPt = computeLineRightEdgeJitterPt(
        humanizerSettings.seed,
        currentPage.pageIndex,
        globalLineIndex + localLineIdx,
        naturalWrap,
        'paper'
      );
      // Reserve small safety margin for left margin drift so glyphs stay strictly <= pageWidth - 12 pt
      const maxAllowablePt = Math.max(80, hardRightLimitPt - bodyMarginLeftPt - 4);
      const targetWidthPt = clamp(baseLineMaxWidthPt + jitterPt, 80, maxAllowablePt);
      return targetWidthPt / lineXHeightPt;
    };

    const wrappedLines = wrapParagraphClustersWithMeta(
      paragraph,
      lineMaxWidthXHeight,
      measureCluster,
      clusterKerning,
      {
        naturalWrap,
        lineMaxWidthFn,
        minBreakGapPt: 16,
        maxSqueezeRatio: 0.90,
        xHeightPt: lineXHeightPt,
      }
    );

    for (const wrapped of wrappedLines) {
      const { clusters, clusterOffsets, advanceScale } = wrapped;
      const lineAdvanceScale = clamp(advanceScale, 0.88, 1.0);
      const sourceStart = currentParagraphStart + headingPrefixLen + wrapped.sourceStart;
      const sourceEnd = currentParagraphStart + headingPrefixLen + wrapped.sourceEnd;
      const sourceText = sanitizedText.slice(sourceStart, sourceEnd);
      const clusterSpans: LayoutClusterSpan[] = [];
      slantTracker.decayLineBreak();
      const linePhase = rng() * Math.PI * 2;
      const lineFreq = 0.8 + rng() * 0.9;
      const marginDrift = computeMarginAndSlopeDrift(rng, humanizerSettings.marginDrift);
      const safeLeftOffset = isCornell
        ? Math.max(-4, marginDrift.leftMarginOffsetPt)
        : marginDrift.leftMarginOffsetPt;
      const lineStartXPt = bodyMarginLeftPt + safeLeftOffset;
      let cursorXPt = lineStartXPt;
      let lastRenderedEndXPt = lineStartXPt;
      const placedGlyphs: RenderedGlyphPlacement[] = [];

      for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
        const cluster = clusters[cIdx];
        const clusterOffset = clusterOffsets[cIdx];
        const spanStart = currentParagraphStart + headingPrefixLen + (clusterOffset?.start ?? 0);
        const spanEnd = currentParagraphStart + headingPrefixLen + (clusterOffset?.end ?? 0);
        if (cluster.base === ' ' || cluster.base === '\t') {
          slantTracker.decaySpace();
          const jitter = computeGlyphJitter(rng, humanizerSettings);
          const spaceAdv =
            (cluster.base === '\t' ? 1.4 : 0.44) *
            lineXHeightPt *
            jitter.spacingScale *
            lineAdvanceScale;
          clusterSpans.push({
            start: spanStart,
            end: spanEnd,
            xPt: cursorXPt,
            advancePt: spaceAdv,
          });
          cursorXPt += spaceAdv;
          continue;
        }

        // Zero-tofu guarantee: skip unsupported symbols/emoji completely (no box/cross glyph rendered)
        if (!isRenderableInProfile(cluster.base, profile)) {
          skippedUnsupportedSet.add(cluster.base);
          clusterSpans.push({
            start: spanStart,
            end: spanEnd,
            xPt: cursorXPt,
            advancePt: 0,
          });
          continue;
        }

        const xRatio = clamp((cursorXPt - lineStartXPt) / contentWidthPt, 0, 1);
        const driftPt =
          computeBaselineDrift(xRatio, linePhase, lineFreq, humanizerSettings.baselineDrift) *
          lineXHeightPt;
        const slopePt = xRatio * marginDrift.lineSlopeEndPt;
        const glyphBaselinePt = currentBaselinePt + driftPt + slopePt;

        const jitter = computeGlyphJitter(rng, humanizerSettings, slantTracker);
        const baseMorphSeed = Math.floor(rng() * 0xffffffff);
        const baseResolved = resolveVariationForChar(cluster.base, profile, picker, rng);

        // Build per-cluster metric lookup using the chosen variations so marks stay tightly aligned
        const chosenMarks = new Map<string, { variation: GlyphVariation; variationIndex: number; isFallback: boolean }>();
        for (const mChar of [cluster.lowerVowel, cluster.upperVowel, cluster.toneMark, cluster.followingVowel, ...cluster.extraMarks]) {
          if (mChar && !chosenMarks.has(mChar)) {
            if (!isRenderableInProfile(mChar, profile)) {
              skippedUnsupportedSet.add(mChar);
              continue;
            }
            chosenMarks.set(mChar, resolveVariationForChar(mChar, profile, picker, rng));
          }
        }

        const shaped = shapeCluster(
          cluster,
          (ch) => {
            if (ch === cluster.base) {
              return {
                bounds: baseResolved.variation.bounds,
                advanceWidth: baseResolved.variation.advanceWidth,
              };
            }
            const found = chosenMarks.get(ch);
            if (found) {
              return {
                bounds: found.variation.bounds,
                advanceWidth: found.variation.advanceWidth,
              };
            }
            return metricsGetter(ch);
          },
          toneHeightOffsetRatio
        );

        const baseBuilt = buildPathsForVariation(
          baseResolved.variation,
          cursorXPt,
          glyphBaselinePt,
          lineXHeightPt,
          linePenWidthPt,
          jitter.scaleX,
          jitter.scaleY,
          jitter.shearX,
          jitter.strokeWidthScale,
          jitter.rotationDeg,
          'base',
          writerSettings.penPreset,
          baseMorphSeed,
          microMorphPercent
        );

        placedGlyphs.push({
          char: cluster.base,
          xPt: cursorXPt,
          baselineYPt: glyphBaselinePt,
          rotationDeg: jitter.rotationDeg,
          sizeScale: isHeading ? jitter.sizeScale * HEADING_SCALE : jitter.sizeScale,
          scaleX: jitter.scaleX,
          scaleY: jitter.scaleY,
          shearX: jitter.shearX,
          strokeWidthScale: jitter.strokeWidthScale,
          variationIndex: baseResolved.variationIndex,
          isFallback: baseResolved.isFallback,
          svgPaths: baseBuilt.svgPaths,
          ...(baseBuilt.centerlinePaths ? { centerlinePaths: baseBuilt.centerlinePaths } : {}),
          ...(baseBuilt.strokeWidth !== undefined ? { strokeWidth: baseBuilt.strokeWidth } : {}),
          role: 'base',
        });
        totalGlyphs += 1;

        for (const mark of shaped.marks) {
          if (!isRenderableInProfile(mark.char, profile)) {
            skippedUnsupportedSet.add(mark.char);
            continue;
          }
          const markResolved =
            chosenMarks.get(mark.char) ?? resolveVariationForChar(mark.char, profile, picker, rng);
          const markMorphSeed = Math.floor(rng() * 0xffffffff);
          const markXPt = cursorXPt + mark.dx * lineXHeightPt;
          const markBaselinePt = glyphBaselinePt + mark.dy * lineXHeightPt;
          const markTilt =
            mark.role === 'following'
              ? jitter.rotationDeg
              : jitter.rotationDeg * 0.55;
          const markBuilt = buildPathsForVariation(
            markResolved.variation,
            markXPt,
            markBaselinePt,
            lineXHeightPt,
            linePenWidthPt,
            jitter.scaleX,
            jitter.scaleY,
            jitter.shearX * 0.65,
            jitter.strokeWidthScale,
            markTilt,
            mark.role,
            writerSettings.penPreset,
            markMorphSeed,
            microMorphPercent
          );
          placedGlyphs.push({
            char: mark.char,
            xPt: markXPt,
            baselineYPt: markBaselinePt,
            rotationDeg: markTilt,
            sizeScale: isHeading ? jitter.sizeScale * HEADING_SCALE : jitter.sizeScale,
            scaleX: jitter.scaleX,
            scaleY: jitter.scaleY,
            shearX: jitter.shearX * 0.65,
            strokeWidthScale: jitter.strokeWidthScale,
            variationIndex: markResolved.variationIndex,
            isFallback: markResolved.isFallback,
            svgPaths: markBuilt.svgPaths,
            ...(markBuilt.centerlinePaths ? { centerlinePaths: markBuilt.centerlinePaths } : {}),
            ...(markBuilt.strokeWidth !== undefined ? { strokeWidth: markBuilt.strokeWidth } : {}),
            role: mark.role,
          });
          totalGlyphs += 1;
        }

        const isCombiningOnly = COMBINING_MARKS.has(cluster.base) && !cluster.followingVowel;
        const nextCluster = cIdx < clusters.length - 1 ? clusters[cIdx + 1] : undefined;
        const kernPt = nextCluster
          ? getOpticalKerning(cluster.base, nextCluster.base, kerningEnabled) * lineXHeightPt
          : 0;
        const advanceWithoutSpacingPt = isCombiningOnly
          ? 0
          : Math.max(
              0.05 * lineXHeightPt,
              shaped.advanceWidth * lineXHeightPt * jitter.spacingScale * lineAdvanceScale
            );
        const advancePt = isCombiningOnly
          ? 0
          : Math.max(
              0.05 * lineXHeightPt,
              advanceWithoutSpacingPt + (kernPt + lineLetterSpacingPt) * lineAdvanceScale
            );
        clusterSpans.push({
          start: spanStart,
          end: spanEnd,
          xPt: cursorXPt,
          advancePt,
        });
        lastRenderedEndXPt = Math.max(lastRenderedEndXPt, cursorXPt + advanceWithoutSpacingPt);
        cursorXPt += advancePt;
      }

      const lineObj: LayoutLine = {
        lineIndex: globalLineIndex,
        baselineYPt: currentBaselinePt,
        glyphs: placedGlyphs,
        sourceStart,
        sourceEnd,
        sourceText,
        advanceScale: lineAdvanceScale,
        clusterSpans,
      };
      if (isHeading && placedGlyphs.length > 0) {
        const startXPt = Number(lineStartXPt.toFixed(2));
        const endXPt = Number(Math.max(lineStartXPt + lineXHeightPt * 0.5, lastRenderedEndXPt).toFixed(2));
        const yPt = Number((currentBaselinePt + lineXHeightPt * 0.24).toFixed(2));
        const underlineSeed =
          (humanizerSettings.seed + currentPage.pageIndex * 10000 + globalLineIndex * 31 + 0x9e3779b9) >>> 0;
        lineObj.isHeading = true;
        lineObj.underline = {
          startXPt,
          endXPt,
          yPt,
          color: HEADING_UNDERLINE_COLOR,
          thicknessPt: Number(Math.max(1.2, linePenWidthPt * 0.95).toFixed(2)),
          points: buildOrganicUnderlinePoints(startXPt, endXPt, yPt, underlineSeed),
        };
      }
      currentPage.lines.push(lineObj);
      advanceLine();
    }
  }

  // Drop a completely empty trailing page created by advancing after the final line
  while (pages.length > 1 && pages[pages.length - 1].lines.length === 0) {
    pages.pop();
  }

  return {
    pages,
    pageCount: pages.length,
    pageWidthPt,
    pageHeightPt,
    orientation,
    missingChars: Array.from(missingSet),
    skippedUnsupportedChars: Array.from(skippedUnsupportedSet),
    totalGlyphs,
    paperLineSpacingPt,
  };
}

export interface OverlayBoxLayoutResult {
  glyphs: RenderedGlyphPlacement[];
  lineCount: number;
  overflowed: boolean;
  missingChars: string[];
  skippedUnsupportedChars?: string[];
}

export const OVERLAY_BOX_PADDING_X_PT = 6;
export const OVERLAY_BOX_PADDING_TOP_PT = 4;
export const OVERLAY_BOX_PADDING_BOTTOM_PT = 4;

/**
 * Lays out text inside a PDF OverlayBox strictly in top-down PDF point coordinates
 * relative to the target page so live SVG preview and exported PDF match 1:1.
 */
export function layoutOverlayBox(
  box: OverlayBox,
  profile: HandwritingProfile,
  humanizerSettings: HumanizerSettings,
  letterSpacing: number = DEFAULT_WRITER_SETTINGS.letterSpacing ?? 10,
  toneHeightOffset: number = DEFAULT_WRITER_SETTINGS.toneHeightOffset ?? 0
): OverlayBoxLayoutResult {
  if (!box.text || box.text.trim().length === 0) {
    return { glyphs: [], lineCount: 0, overflowed: false, missingChars: [], skippedUnsupportedChars: [] };
  }

  // Derive deterministic per-box seed so editing one box never jitters unrelated boxes
  let boxHash = humanizerSettings.seed | 0;
  for (let i = 0; i < box.id.length; i++) {
    boxHash = (Math.imul(31, boxHash) + box.id.charCodeAt(i)) | 0;
  }
  const rng = createSeededRng(boxHash >>> 0);
  const picker = new VariationPicker();
  const slantTracker = new SlantMomentumTracker();
  const missingSet = new Set<string>();
  const skippedUnsupportedSet = new Set<string>();
  const kerningEnabled =
    humanizerSettings.opticalKerning ?? DEFAULT_HUMANIZER_SETTINGS.opticalKerning ?? true;
  const microMorphPercent =
    humanizerSettings.microMorph ?? DEFAULT_HUMANIZER_SETTINGS.microMorph ?? 55;
  const letterSpacingRatio = letterSpacing / 100;
  const toneHeightOffsetRatio = toneHeightOffset / 100;

  const xHeightPt = Math.max(5.5, box.fontSize * 0.6);
  const letterSpacingPt = letterSpacingRatio * xHeightPt;
  const penWidthPt = Math.max(0.55, box.penWidth * (box.fontSize / 16));
  const innerWidthPt = Math.max(24, box.widthPt - OVERLAY_BOX_PADDING_X_PT * 2);
  const maxWidthXHeight = innerWidthPt / xHeightPt;
  const lineStepPt = Math.max(box.fontSize * 1.15, box.lineHeight);
  const minBaselinePt = box.yPt + OVERLAY_BOX_PADDING_TOP_PT + xHeightPt;
  const firstBaselinePt = box.yPt + OVERLAY_BOX_PADDING_TOP_PT + xHeightPt * 1.45;
  const maxBaselinePt = box.yPt + box.heightPt - OVERLAY_BOX_PADDING_BOTTOM_PT;
  const maxLeftShiftPt = Math.min(2.5, Math.max(0, OVERLAY_BOX_PADDING_X_PT - 2));

  const metricsGetter = (ch: string) =>
    getMetricsForChar(profile, ch, missingSet, skippedUnsupportedSet);
  const measureCluster = (cluster: ThaiCluster) => {
    const isWhitespace = cluster.base === ' ' || cluster.base === '\t';
    const isCombiningOnly = COMBINING_MARKS.has(cluster.base) && !cluster.followingVowel;
    const baseAdv = shapeCluster(cluster, metricsGetter).advanceWidth;
    if (isWhitespace || isCombiningOnly) return baseAdv;
    return Math.max(0.05, baseAdv + letterSpacingRatio);
  };
  const clusterKerning = (prev: ThaiCluster, next: ThaiCluster) =>
    getOpticalKerning(prev.base, next.base, kerningEnabled);

  const placedGlyphs: RenderedGlyphPlacement[] = [];
  const paragraphs = sanitizeInputText(box.text).split('\n');
  let currentBaselinePt = firstBaselinePt;
  let lineCount = 0;
  let overflowed = false;

  for (const paragraph of paragraphs) {
    if (paragraph.trim().length === 0) {
      slantTracker.decayLineBreak();
      currentBaselinePt += lineStepPt;
      lineCount += 1;
      continue;
    }

    const lineMaxWidthFn = (localLineIdx: number) => {
      // Overlay mode: jitter <= 0 only so text never overflows outside the box
      const jitterPt = computeLineRightEdgeJitterPt(
        boxHash >>> 0,
        box.pageIndex,
        lineCount + localLineIdx,
        true,
        'overlay'
      );
      const targetWidthPt = Math.max(24, innerWidthPt + jitterPt);
      return targetWidthPt / xHeightPt;
    };

    const wrappedLines = wrapParagraphClustersWithMeta(
      paragraph,
      maxWidthXHeight,
      measureCluster,
      clusterKerning,
      {
        naturalWrap: true,
        lineMaxWidthFn,
        minBreakGapPt: 16,
        maxSqueezeRatio: 0.90,
        xHeightPt,
      }
    );

    for (const wrapped of wrappedLines) {
      const { clusters, advanceScale } = wrapped;
      const lineAdvanceScale = clamp(advanceScale, 0.88, 1.0);
      slantTracker.decayLineBreak();
      lineCount += 1;
      const isLineOverflow = currentBaselinePt > maxBaselinePt + 1;
      if (isLineOverflow) {
        overflowed = true;
      }

      const linePhase = rng() * Math.PI * 2;
      const lineFreq = 0.8 + rng() * 0.9;
      const marginDrift = computeMarginAndSlopeDrift(rng, humanizerSettings.marginDrift);
      const clampedLeftOffsetPt = clamp(
        marginDrift.leftMarginOffsetPt,
        -maxLeftShiftPt,
        maxLeftShiftPt
      );
      const lineStartXPt = box.xPt + OVERLAY_BOX_PADDING_X_PT + clampedLeftOffsetPt;
      let cursorXPt = lineStartXPt;

      for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
        const cluster = clusters[cIdx];
        if (cluster.base === ' ' || cluster.base === '\t') {
          slantTracker.decaySpace();
          const jitter = computeGlyphJitter(rng, humanizerSettings);
          cursorXPt +=
            (cluster.base === '\t' ? 1.4 : 0.44) *
            xHeightPt *
            jitter.spacingScale *
            lineAdvanceScale;
          continue;
        }

        if (!isRenderableInProfile(cluster.base, profile)) {
          skippedUnsupportedSet.add(cluster.base);
          continue;
        }

        const xRatio = clamp((cursorXPt - lineStartXPt) / innerWidthPt, 0, 1);
        const driftPt =
          computeBaselineDrift(xRatio, linePhase, lineFreq, humanizerSettings.baselineDrift) *
          xHeightPt;
        const slopePt = xRatio * marginDrift.lineSlopeEndPt;
        const rawGlyphBaselinePt = currentBaselinePt + driftPt + slopePt;
        const glyphBaselinePt = isLineOverflow
          ? rawGlyphBaselinePt
          : clamp(rawGlyphBaselinePt, minBaselinePt, Math.max(minBaselinePt, maxBaselinePt));

        const jitter = computeGlyphJitter(rng, humanizerSettings, slantTracker);
        const baseMorphSeed = Math.floor(rng() * 0xffffffff);
        const baseResolved = resolveVariationForChar(cluster.base, profile, picker, rng);

        const chosenMarks = new Map<
          string,
          { variation: GlyphVariation; variationIndex: number; isFallback: boolean }
        >();
        for (const mChar of [
          cluster.lowerVowel,
          cluster.upperVowel,
          cluster.toneMark,
          cluster.followingVowel,
          ...cluster.extraMarks,
        ]) {
          if (mChar && !chosenMarks.has(mChar)) {
            if (!isRenderableInProfile(mChar, profile)) {
              skippedUnsupportedSet.add(mChar);
              continue;
            }
            chosenMarks.set(mChar, resolveVariationForChar(mChar, profile, picker, rng));
          }
        }

        const shaped = shapeCluster(
          cluster,
          (ch) => {
            if (ch === cluster.base) {
              return {
                bounds: baseResolved.variation.bounds,
                advanceWidth: baseResolved.variation.advanceWidth,
              };
            }
            const found = chosenMarks.get(ch);
            if (found) {
              return {
                bounds: found.variation.bounds,
                advanceWidth: found.variation.advanceWidth,
              };
            }
            return metricsGetter(ch);
          },
          toneHeightOffsetRatio
        );

        const baseBuilt = buildPathsForVariation(
          baseResolved.variation,
          cursorXPt,
          glyphBaselinePt,
          xHeightPt,
          penWidthPt,
          jitter.scaleX,
          jitter.scaleY,
          jitter.shearX,
          jitter.strokeWidthScale,
          jitter.rotationDeg,
          'base',
          box.penPreset,
          baseMorphSeed,
          microMorphPercent
        );

        placedGlyphs.push({
          char: cluster.base,
          xPt: cursorXPt,
          baselineYPt: glyphBaselinePt,
          rotationDeg: jitter.rotationDeg,
          sizeScale: jitter.sizeScale,
          scaleX: jitter.scaleX,
          scaleY: jitter.scaleY,
          shearX: jitter.shearX,
          strokeWidthScale: jitter.strokeWidthScale,
          variationIndex: baseResolved.variationIndex,
          isFallback: baseResolved.isFallback,
          svgPaths: baseBuilt.svgPaths,
          ...(baseBuilt.centerlinePaths ? { centerlinePaths: baseBuilt.centerlinePaths } : {}),
          ...(baseBuilt.strokeWidth !== undefined ? { strokeWidth: baseBuilt.strokeWidth } : {}),
          role: 'base',
        });

        for (const mark of shaped.marks) {
          if (!isRenderableInProfile(mark.char, profile)) {
            skippedUnsupportedSet.add(mark.char);
            continue;
          }
          const markResolved =
            chosenMarks.get(mark.char) ?? resolveVariationForChar(mark.char, profile, picker, rng);
          const markMorphSeed = Math.floor(rng() * 0xffffffff);
          const markXPt = cursorXPt + mark.dx * xHeightPt;
          const markBaselinePt = glyphBaselinePt + mark.dy * xHeightPt;
          const markTilt =
            mark.role === 'following' ? jitter.rotationDeg : jitter.rotationDeg * 0.55;
          const markBuilt = buildPathsForVariation(
            markResolved.variation,
            markXPt,
            markBaselinePt,
            xHeightPt,
            penWidthPt,
            jitter.scaleX,
            jitter.scaleY,
            jitter.shearX * 0.65,
            jitter.strokeWidthScale,
            markTilt,
            mark.role,
            box.penPreset,
            markMorphSeed,
            microMorphPercent
          );
          placedGlyphs.push({
            char: mark.char,
            xPt: markXPt,
            baselineYPt: markBaselinePt,
            rotationDeg: markTilt,
            sizeScale: jitter.sizeScale,
            scaleX: jitter.scaleX,
            scaleY: jitter.scaleY,
            shearX: jitter.shearX * 0.65,
            strokeWidthScale: jitter.strokeWidthScale,
            variationIndex: markResolved.variationIndex,
            isFallback: markResolved.isFallback,
            svgPaths: markBuilt.svgPaths,
            ...(markBuilt.centerlinePaths ? { centerlinePaths: markBuilt.centerlinePaths } : {}),
            ...(markBuilt.strokeWidth !== undefined ? { strokeWidth: markBuilt.strokeWidth } : {}),
            role: mark.role,
          });
        }

        const isCombiningOnly = COMBINING_MARKS.has(cluster.base) && !cluster.followingVowel;
        const nextCluster = cIdx < clusters.length - 1 ? clusters[cIdx + 1] : undefined;
        const kernPt = nextCluster
          ? getOpticalKerning(cluster.base, nextCluster.base, kerningEnabled) * xHeightPt
          : 0;
        cursorXPt += isCombiningOnly
          ? 0
          : Math.max(
              0.05 * xHeightPt,
              (shaped.advanceWidth * xHeightPt * jitter.spacingScale + kernPt + letterSpacingPt) *
                lineAdvanceScale
            );
      }

      currentBaselinePt += lineStepPt;
    }
  }

  return {
    glyphs: placedGlyphs,
    lineCount,
    overflowed,
    missingChars: Array.from(missingSet),
    skippedUnsupportedChars: Array.from(skippedUnsupportedSet),
  };
}

