import getStroke from 'perfect-freehand';
import {
  COMBINING_MARKS,
  NARROW_PUNCTUATION,
  NIKHAHIT,
  SARA_AM,
} from '../data/characterPacks';
import type {
  GlyphVariation,
  HandwritingProfile,
  StrokeBounds,
  StrokePoint,
} from '../types/handwriting';

export const GUIDE_ASCENDER_RATIO = 0.18;
export const GUIDE_XHEIGHT_RATIO = 0.42;
export const GUIDE_BASELINE_RATIO = 0.72;
export const GUIDE_DESCENDER_RATIO = 0.88;

export const XHEIGHT_NORM = 1;
export const ASCENDER_NORM = -(GUIDE_BASELINE_RATIO - GUIDE_ASCENDER_RATIO) / (GUIDE_BASELINE_RATIO - GUIDE_XHEIGHT_RATIO); // -1.8
export const DESCENDER_NORM = (GUIDE_DESCENDER_RATIO - GUIDE_BASELINE_RATIO) / (GUIDE_BASELINE_RATIO - GUIDE_XHEIGHT_RATIO); // +0.533

export function computeStrokeBounds(strokes: StrokePoint[][]): StrokeBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const stroke of strokes) {
    for (const point of stroke) {
      const [x, y] = point;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0.5, maxY: 0, width: 0.5, height: 0 };
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0.01, maxX - minX),
    height: Math.max(0.01, maxY - minY),
  };
}

export function calculateAdvanceWidth(char: string, bounds: StrokeBounds): number {
  if (COMBINING_MARKS.has(char)) {
    return 0;
  }
  if (char === ' ') {
    return 0.44;
  }
  if (NARROW_PUNCTUATION.has(char)) {
    return Math.max(0.26, bounds.width + 0.14);
  }
  return Math.max(0.36, bounds.width + 0.16);
}

export function normalizeStrokes(
  rawStrokes: StrokePoint[][],
  canvasHeight: number,
  char: string
): { strokes: StrokePoint[][]; bounds: StrokeBounds; advanceWidth: number } {
  const validStrokes = rawStrokes.filter((stroke) => stroke.length > 0);
  const safeHeight = Math.max(100, canvasHeight);
  const baselineY = safeHeight * GUIDE_BASELINE_RATIO;
  const xHeightPx = Math.max(24, safeHeight * (GUIDE_BASELINE_RATIO - GUIDE_XHEIGHT_RATIO));

  let rawMinX = Infinity;
  for (const stroke of validStrokes) {
    for (const [x] of stroke) {
      if (x < rawMinX) rawMinX = x;
    }
  }
  if (!Number.isFinite(rawMinX)) {
    rawMinX = 0;
  }

  const normalized: StrokePoint[][] = validStrokes.map((stroke) =>
    stroke.map(([x, y, pressure]) => [
      Number(((x - rawMinX) / xHeightPx).toFixed(4)),
      Number(((y - baselineY) / xHeightPx).toFixed(4)),
      Number(Math.min(1, Math.max(0.08, pressure || 0.5)).toFixed(3)),
    ])
  );

  const bounds = computeStrokeBounds(normalized);
  const advanceWidth = Number(calculateAdvanceWidth(char, bounds).toFixed(4));

  return { strokes: normalized, bounds, advanceWidth };
}

export function createGlyphVariationFromNormalized(
  char: string,
  slotIndex: number,
  strokes: StrokePoint[][],
  id?: string
): GlyphVariation {
  const bounds = computeStrokeBounds(strokes);
  const advanceWidth = Number(calculateAdvanceWidth(char, bounds).toFixed(4));
  return {
    id: id ?? `${char}-slot-${slotIndex}-${Date.now()}`,
    slotIndex,
    strokes,
    bounds,
    advanceWidth,
    createdAt: new Date().toISOString(),
  };
}

export function denormalizeStrokesToCanvas(
  variation: GlyphVariation,
  canvasWidth: number,
  canvasHeight: number
): StrokePoint[][] {
  const baselineY = canvasHeight * GUIDE_BASELINE_RATIO;
  const xHeightPx = canvasHeight * (GUIDE_BASELINE_RATIO - GUIDE_XHEIGHT_RATIO);
  const glyphWidthPx = variation.bounds.width * xHeightPx;
  const startX = (canvasWidth - glyphWidthPx) / 2 - variation.bounds.minX * xHeightPx;

  return variation.strokes.map((stroke) =>
    stroke.map(([x, y, p]) => [
      startX + x * xHeightPx,
      baselineY + y * xHeightPx,
      p,
    ])
  );
}

function hasPressureVariation(points: StrokePoint[]): boolean {
  if (points.length < 3) return false;
  let minP = Infinity;
  let maxP = -Infinity;
  for (const [, , p] of points) {
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
  }
  return maxP - minP > 0.04;
}

export function renderStrokeOutline(points: StrokePoint[], size: number): number[][] {
  if (points.length === 0) return [];
  const simulated = !hasPressureVariation(points);

  if (points.length === 1) {
    const [x, y, p] = points[0];
    const dotStroke: StrokePoint[] = [
      [x, y, p],
      [x + 0.01, y + 0.01, p],
    ];
    return getStroke(dotStroke, {
      size: Math.max(0.4, size),
      thinning: 0.45,
      smoothing: 0.5,
      streamline: 0.4,
      simulatePressure: true,
    });
  }

  return getStroke(points, {
    size: Math.max(0.4, size),
    thinning: 0.55,
    smoothing: 0.5,
    streamline: 0.45,
    simulatePressure: simulated,
    start: { taper: 0, cap: true },
    end: { taper: 0, cap: true },
  });
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return n.toFixed(2);
}

/**
 * Generates an explicit SVG path using only M, Q, and Z commands
 * (no chained Q shorthand) so both Canvas Path2D and pdf-lib drawSvgPath
 * parse the outline identically.
 */
export function getSvgPathFromStroke(outline: number[][]): string {
  const len = outline.length;
  if (len < 3) return '';

  const parts: string[] = [];
  const first = outline[0];
  const last = outline[len - 1];
  const startX = (first[0] + last[0]) / 2;
  const startY = (first[1] + last[1]) / 2;

  parts.push(`M ${fmt(startX)} ${fmt(startY)}`);

  for (let i = 0; i < len; i++) {
    const curr = outline[i];
    const next = outline[(i + 1) % len];
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    parts.push(`Q ${fmt(curr[0])} ${fmt(curr[1])} ${fmt(midX)} ${fmt(midY)}`);
  }

  parts.push('Z');
  return parts.join(' ');
}

function makeCircleStroke(cx: number, cy: number, rx: number, ry: number, steps = 10): StrokePoint[] {
  const pts: StrokePoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    const p = 0.48 + 0.16 * Math.sin(angle);
    pts.push([cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry, p]);
  }
  return pts;
}

const NIKHAHIT_FALLBACK_STROKES: StrokePoint[][] = [
  makeCircleStroke(0.18, -1.26, 0.085, 0.085, 10),
];

export function getFallbackGlyphVariation(char: string): GlyphVariation {
  if (char === NIKHAHIT) {
    return createGlyphVariationFromNormalized(
      NIKHAHIT,
      0,
      NIKHAHIT_FALLBACK_STROKES,
      'fallback-nikhahit'
    );
  }

  if (COMBINING_MARKS.has(char)) {
    const isLower = char === 'ุ' || char === 'ู';
    const baseY = isLower ? 0.24 : -1.24;
    const stroke: StrokePoint[] =
      char === '่'
        ? [[0.18, baseY - 0.18, 0.5], [0.18, baseY + 0.02, 0.6]]
        : [[0.08, baseY, 0.48], [0.22, baseY - 0.1, 0.58], [0.3, baseY, 0.45]];
    return createGlyphVariationFromNormalized(char, 0, [stroke], `fallback-${char}`);
  }

  // Deterministic faint box with subtle diagonal so untrained characters remain readable & non-blocking
  const code = char.codePointAt(0) ?? 0;
  const w = NARROW_PUNCTUATION.has(char) ? 0.22 : 0.48;
  const top = -0.82;
  const bot = -0.02;
  const strokes: StrokePoint[][] = [
    [
      [0.02, top, 0.35],
      [w, top, 0.35],
      [w, bot, 0.35],
      [0.02, bot, 0.35],
      [0.02, top, 0.35],
    ],
  ];
  if (code % 2 === 0) {
    strokes.push([
      [0.08, bot - 0.14, 0.3],
      [w - 0.06, top + 0.14, 0.35],
    ]);
  } else {
    strokes.push([
      [0.08, top + 0.14, 0.3],
      [w - 0.06, bot - 0.14, 0.35],
    ]);
  }
  return createGlyphVariationFromNormalized(char, 0, strokes, `fallback-${char}`);
}

export function extractNikhahitVariation(
  profile: HandwritingProfile
): { variation: GlyphVariation; isFallback: boolean } {
  const direct = profile.glyphs[NIKHAHIT];
  if (direct && direct.length > 0) {
    return { variation: direct[0], isFallback: false };
  }

  const saraAmVars = profile.glyphs[SARA_AM];
  if (saraAmVars && saraAmVars.length > 0) {
    const sample = saraAmVars[0];
    // Sara Am typically contains a small elevated circle stroke + taller right stem stroke.
    const upperCandidates = sample.strokes.filter((stroke) => {
      const b = computeStrokeBounds([stroke]);
      return b.maxY < -0.55 && b.height < 0.55;
    });
    if (upperCandidates.length > 0) {
      const ring = upperCandidates[0];
      const rb = computeStrokeBounds([ring]);
      const shifted: StrokePoint[] = ring.map(([x, y, p]) => [x - rb.minX, y, p]);
      return {
        variation: createGlyphVariationFromNormalized(NIKHAHIT, 0, [shifted], 'derived-nikhahit'),
        isFallback: false,
      };
    }
  }

  return {
    variation: getFallbackGlyphVariation(NIKHAHIT),
    isFallback: true,
  };
}
