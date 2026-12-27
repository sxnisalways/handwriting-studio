import { COMBINING_MARKS, NIKHAHIT } from '../data/characterPacks';
import type {
  GlyphVariation,
  HandwritingProfile,
  HumanizerSettings,
  OverlayBox,
  PaperTemplate,
  StrokePoint,
  WriterSettings,
} from '../types/handwriting';
import {
  VariationPicker,
  computeBaselineDrift,
  computeGlyphJitter,
  createSeededRng,
} from './humanizer';
import {
  extractNikhahitVariation,
  getFallbackGlyphVariation,
  getSvgPathFromStroke,
  renderStrokeOutline,
} from './strokeUtils';
import {
  shapeCluster,
  wrapParagraphClusters,
  type GlyphMetrics,
  type ThaiCluster,
} from './thaiShaper';

export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;
export const PAGE_MARGIN_TOP_PT = 64;
export const PAGE_MARGIN_BOTTOM_PT = 56;
export const PAGE_MARGIN_LEFT_PT = 52;
export const PAGE_MARGIN_RIGHT_PT = 48;
export const GRID_CELL_SIZE_PT = 18;
export const CONTENT_WIDTH_PT = A4_WIDTH_PT - PAGE_MARGIN_LEFT_PT - PAGE_MARGIN_RIGHT_PT;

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
  variationIndex: number;
  isFallback: boolean;
  svgPaths: string[];
  role: 'base' | 'lower' | 'upper' | 'tone' | 'following' | 'extra';
}

export interface LayoutLine {
  lineIndex: number;
  baselineYPt: number;
  glyphs: RenderedGlyphPlacement[];
}

export interface LayoutPage {
  pageIndex: number; // 0-based
  pageNumber: number; // 1-based
  lines: LayoutLine[];
  ruledLineYsPt: number[];
}

export interface LayoutDocumentResult {
  pages: LayoutPage[];
  pageCount: number;
  missingChars: string[];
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
        showMarginLine: true,
      };
    case 'lined-white':
      return {
        background: '#FFFFFF',
        lineColor: '#D4DFEE',
        marginLineColor: '#E8B8B8',
        showHorizontalLines: true,
        showVerticalLines: false,
        showMarginLine: true,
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
  lineHeightPt: number
): { ys: number[]; spacing: number } {
  const spacing =
    template === 'grid'
      ? Math.max(16, Math.round(lineHeightPt / GRID_CELL_SIZE_PT) * GRID_CELL_SIZE_PT || GRID_CELL_SIZE_PT)
      : Math.max(18, lineHeightPt);

  const ys: number[] = [];
  if (template === 'grid') {
    for (let y = GRID_CELL_SIZE_PT * 2; y <= A4_HEIGHT_PT - GRID_CELL_SIZE_PT; y += GRID_CELL_SIZE_PT) {
      ys.push(Number(y.toFixed(2)));
    }
    return { ys, spacing };
  }

  for (let y = PAGE_MARGIN_TOP_PT; y <= A4_HEIGHT_PT - PAGE_MARGIN_BOTTOM_PT; y += spacing) {
    ys.push(Number(y.toFixed(2)));
  }
  return { ys, spacing };
}

function getMetricsForChar(
  profile: HandwritingProfile,
  char: string,
  missingSet: Set<string>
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
  sizeScale: number,
  rotationDeg: number,
  pivotXNorm: number,
  pivotYNorm: number
): StrokePoint[][] {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const effScale = xHeightPt * sizeScale;

  return strokes.map((stroke) =>
    stroke.map(([nx, ny, p]) => {
      const lx = (nx - pivotXNorm) * effScale;
      const ly = (ny - pivotYNorm) * effScale;
      const rx = lx * cos - ly * sin;
      const ry = lx * sin + ly * cos;
      return [
        originXPt + pivotXNorm * xHeightPt + rx,
        baselineYPt + pivotYNorm * xHeightPt + ry,
        p,
      ] as StrokePoint;
    })
  );
}

function buildSvgPathsForVariation(
  variation: GlyphVariation,
  originXPt: number,
  baselineYPt: number,
  xHeightPt: number,
  penWidthPt: number,
  sizeScale: number,
  rotationDeg: number,
  role: RenderedGlyphPlacement['role']
): string[] {
  const pivotX = variation.bounds.minX + variation.bounds.width * 0.5;
  const pivotY = variation.bounds.minY + variation.bounds.height * 0.5;
  const transformed = transformPointsToPage(
    variation.strokes,
    originXPt,
    baselineYPt,
    xHeightPt,
    sizeScale,
    rotationDeg,
    pivotX,
    pivotY
  );

  // Slightly finer stroke width on small Thai combining marks keeps stacked tone marks crisp
  const strokeSize =
    role === 'upper' || role === 'tone' || role === 'lower' || role === 'extra'
      ? Math.max(0.85, penWidthPt * 0.88)
      : Math.max(1.0, penWidthPt);

  const paths: string[] = [];
  for (const stroke of transformed) {
    const outline = renderStrokeOutline(stroke, strokeSize);
    const svgPath = getSvgPathFromStroke(outline);
    if (svgPath) {
      paths.push(svgPath);
    }
  }
  return paths;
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
  const missingSet = new Set<string>();

  // Visual x-height scales comfortably with writer fontSize (default 18 -> ~10.8pt x-height)
  const xHeightPt = Math.max(6, writerSettings.fontSize * 0.6);
  const penWidthPt = Math.max(0.6, writerSettings.penWidth * (writerSettings.fontSize / 16));
  const { ys: ruledLineYsPt, spacing: paperLineSpacingPt } = computeRuledLineYs(
    writerSettings.paperTemplate,
    writerSettings.lineHeight
  );

  const lineStepPt = writerSettings.snapToLines
    ? paperLineSpacingPt
    : Math.max(writerSettings.fontSize * 1.15, writerSettings.lineHeight);

  const startBaselinePt = writerSettings.snapToLines
    ? writerSettings.paperTemplate === 'grid'
      ? GRID_CELL_SIZE_PT * 4
      : ruledLineYsPt[0] ?? PAGE_MARGIN_TOP_PT
    : PAGE_MARGIN_TOP_PT;

  const maxBaselinePt = A4_HEIGHT_PT - PAGE_MARGIN_BOTTOM_PT;
  const maxWidthXHeight = CONTENT_WIDTH_PT / xHeightPt;

  const metricsGetter = (ch: string) => getMetricsForChar(profile, ch, missingSet);
  const measureCluster = (cluster: ThaiCluster) => shapeCluster(cluster, metricsGetter).advanceWidth;

  const pages: LayoutPage[] = [];
  let currentPage: LayoutPage = {
    pageIndex: 0,
    pageNumber: 1,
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
        lines: [],
        ruledLineYsPt,
      };
      pages.push(currentPage);
      currentBaselinePt = startBaselinePt;
    }
    globalLineIndex += 1;
  };

  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const paragraph = paragraphs[pIdx];

    if (paragraph.trim().length === 0) {
      advanceLine();
      continue;
    }

    const wrappedLines = wrapParagraphClusters(paragraph, maxWidthXHeight, measureCluster);

    for (const clusters of wrappedLines) {
      const linePhase = rng() * Math.PI * 2;
      const lineFreq = 0.8 + rng() * 0.9;
      let cursorXPt = PAGE_MARGIN_LEFT_PT;
      const placedGlyphs: RenderedGlyphPlacement[] = [];

      for (const cluster of clusters) {
        if (cluster.base === ' ' || cluster.base === '\t') {
          const jitter = computeGlyphJitter(rng, humanizerSettings);
          const spaceAdv = (cluster.base === '\t' ? 1.4 : 0.44) * xHeightPt * jitter.spacingScale;
          cursorXPt += spaceAdv;
          continue;
        }

        const xRatio = (cursorXPt - PAGE_MARGIN_LEFT_PT) / CONTENT_WIDTH_PT;
        const driftPt =
          computeBaselineDrift(xRatio, linePhase, lineFreq, humanizerSettings.baselineDrift) *
          xHeightPt;
        const glyphBaselinePt = currentBaselinePt + driftPt;

        const jitter = computeGlyphJitter(rng, humanizerSettings);
        const baseResolved = resolveVariationForChar(cluster.base, profile, picker, rng);

        // Build per-cluster metric lookup using the chosen variations so marks stay tightly aligned
        const chosenMarks = new Map<string, { variation: GlyphVariation; variationIndex: number; isFallback: boolean }>();
        for (const mChar of [cluster.lowerVowel, cluster.upperVowel, cluster.toneMark, cluster.followingVowel, ...cluster.extraMarks]) {
          if (mChar && !chosenMarks.has(mChar)) {
            chosenMarks.set(mChar, resolveVariationForChar(mChar, profile, picker, rng));
          }
        }

        const shaped = shapeCluster(cluster, (ch) => {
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
        });

        const basePaths = buildSvgPathsForVariation(
          baseResolved.variation,
          cursorXPt,
          glyphBaselinePt,
          xHeightPt,
          penWidthPt,
          jitter.sizeScale,
          jitter.rotationDeg,
          'base'
        );

        placedGlyphs.push({
          char: cluster.base,
          xPt: cursorXPt,
          baselineYPt: glyphBaselinePt,
          rotationDeg: jitter.rotationDeg,
          sizeScale: jitter.sizeScale,
          variationIndex: baseResolved.variationIndex,
          isFallback: baseResolved.isFallback,
          svgPaths: basePaths,
          role: 'base',
        });
        totalGlyphs += 1;

        for (const mark of shaped.marks) {
          const markResolved =
            chosenMarks.get(mark.char) ?? resolveVariationForChar(mark.char, profile, picker, rng);
          const markXPt = cursorXPt + mark.dx * xHeightPt;
          const markBaselinePt = glyphBaselinePt + mark.dy * xHeightPt;
          const markTilt =
            mark.role === 'following'
              ? jitter.rotationDeg
              : jitter.rotationDeg * 0.55;
          const markPaths = buildSvgPathsForVariation(
            markResolved.variation,
            markXPt,
            markBaselinePt,
            xHeightPt,
            penWidthPt,
            jitter.sizeScale,
            markTilt,
            mark.role
          );
          placedGlyphs.push({
            char: mark.char,
            xPt: markXPt,
            baselineYPt: markBaselinePt,
            rotationDeg: markTilt,
            sizeScale: jitter.sizeScale,
            variationIndex: markResolved.variationIndex,
            isFallback: markResolved.isFallback,
            svgPaths: markPaths,
            role: mark.role,
          });
          totalGlyphs += 1;
        }

        const isCombiningOnly = COMBINING_MARKS.has(cluster.base) && !cluster.followingVowel;
        const advancePt = isCombiningOnly ? 0 : shaped.advanceWidth * xHeightPt * jitter.spacingScale;
        cursorXPt += advancePt;
      }

      currentPage.lines.push({
        lineIndex: globalLineIndex,
        baselineYPt: currentBaselinePt,
        glyphs: placedGlyphs,
      });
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
    missingChars: Array.from(missingSet),
    totalGlyphs,
    paperLineSpacingPt,
  };
}

export interface OverlayBoxLayoutResult {
  glyphs: RenderedGlyphPlacement[];
  lineCount: number;
  overflowed: boolean;
  missingChars: string[];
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
  humanizerSettings: HumanizerSettings
): OverlayBoxLayoutResult {
  if (!box.text || box.text.trim().length === 0) {
    return { glyphs: [], lineCount: 0, overflowed: false, missingChars: [] };
  }

  // Derive deterministic per-box seed so editing one box never jitters unrelated boxes
  let boxHash = humanizerSettings.seed | 0;
  for (let i = 0; i < box.id.length; i++) {
    boxHash = (Math.imul(31, boxHash) + box.id.charCodeAt(i)) | 0;
  }
  const rng = createSeededRng(boxHash >>> 0);
  const picker = new VariationPicker();
  const missingSet = new Set<string>();

  const xHeightPt = Math.max(5.5, box.fontSize * 0.6);
  const penWidthPt = Math.max(0.55, box.penWidth * (box.fontSize / 16));
  const innerWidthPt = Math.max(24, box.widthPt - OVERLAY_BOX_PADDING_X_PT * 2);
  const maxWidthXHeight = innerWidthPt / xHeightPt;
  const lineStepPt = Math.max(box.fontSize * 1.15, box.lineHeight);
  const firstBaselinePt = box.yPt + OVERLAY_BOX_PADDING_TOP_PT + xHeightPt * 1.45;
  const maxBaselinePt = box.yPt + box.heightPt - OVERLAY_BOX_PADDING_BOTTOM_PT;

  const metricsGetter = (ch: string) => getMetricsForChar(profile, ch, missingSet);
  const measureCluster = (cluster: ThaiCluster) => shapeCluster(cluster, metricsGetter).advanceWidth;

  const placedGlyphs: RenderedGlyphPlacement[] = [];
  const paragraphs = box.text.replace(/\r\n/g, '\n').split('\n');
  let currentBaselinePt = firstBaselinePt;
  let lineCount = 0;
  let overflowed = false;

  for (const paragraph of paragraphs) {
    if (paragraph.trim().length === 0) {
      currentBaselinePt += lineStepPt;
      lineCount += 1;
      continue;
    }

    const wrappedLines = wrapParagraphClusters(paragraph, maxWidthXHeight, measureCluster);

    for (const clusters of wrappedLines) {
      lineCount += 1;
      if (currentBaselinePt > maxBaselinePt + 1) {
        overflowed = true;
      }

      const linePhase = rng() * Math.PI * 2;
      const lineFreq = 0.8 + rng() * 0.9;
      let cursorXPt = box.xPt + OVERLAY_BOX_PADDING_X_PT;

      for (const cluster of clusters) {
        if (cluster.base === ' ' || cluster.base === '\t') {
          const jitter = computeGlyphJitter(rng, humanizerSettings);
          cursorXPt += (cluster.base === '\t' ? 1.4 : 0.44) * xHeightPt * jitter.spacingScale;
          continue;
        }

        const xRatio = (cursorXPt - (box.xPt + OVERLAY_BOX_PADDING_X_PT)) / innerWidthPt;
        const driftPt =
          computeBaselineDrift(xRatio, linePhase, lineFreq, humanizerSettings.baselineDrift) *
          xHeightPt;
        const glyphBaselinePt = currentBaselinePt + driftPt;

        const jitter = computeGlyphJitter(rng, humanizerSettings);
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
            chosenMarks.set(mChar, resolveVariationForChar(mChar, profile, picker, rng));
          }
        }

        const shaped = shapeCluster(cluster, (ch) => {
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
        });

        const basePaths = buildSvgPathsForVariation(
          baseResolved.variation,
          cursorXPt,
          glyphBaselinePt,
          xHeightPt,
          penWidthPt,
          jitter.sizeScale,
          jitter.rotationDeg,
          'base'
        );

        placedGlyphs.push({
          char: cluster.base,
          xPt: cursorXPt,
          baselineYPt: glyphBaselinePt,
          rotationDeg: jitter.rotationDeg,
          sizeScale: jitter.sizeScale,
          variationIndex: baseResolved.variationIndex,
          isFallback: baseResolved.isFallback,
          svgPaths: basePaths,
          role: 'base',
        });

        for (const mark of shaped.marks) {
          const markResolved =
            chosenMarks.get(mark.char) ?? resolveVariationForChar(mark.char, profile, picker, rng);
          const markXPt = cursorXPt + mark.dx * xHeightPt;
          const markBaselinePt = glyphBaselinePt + mark.dy * xHeightPt;
          const markTilt =
            mark.role === 'following' ? jitter.rotationDeg : jitter.rotationDeg * 0.55;
          const markPaths = buildSvgPathsForVariation(
            markResolved.variation,
            markXPt,
            markBaselinePt,
            xHeightPt,
            penWidthPt,
            jitter.sizeScale,
            markTilt,
            mark.role
          );
          placedGlyphs.push({
            char: mark.char,
            xPt: markXPt,
            baselineYPt: markBaselinePt,
            rotationDeg: markTilt,
            sizeScale: jitter.sizeScale,
            variationIndex: markResolved.variationIndex,
            isFallback: markResolved.isFallback,
            svgPaths: markPaths,
            role: mark.role,
          });
        }

        const isCombiningOnly = COMBINING_MARKS.has(cluster.base) && !cluster.followingVowel;
        cursorXPt += isCombiningOnly ? 0 : shaped.advanceWidth * xHeightPt * jitter.spacingScale;
      }

      currentBaselinePt += lineStepPt;
    }
  }

  return {
    glyphs: placedGlyphs,
    lineCount,
    overflowed,
    missingChars: Array.from(missingSet),
  };
}

