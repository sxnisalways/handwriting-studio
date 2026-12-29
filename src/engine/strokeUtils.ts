import getStroke from 'perfect-freehand';
import {
  ALL_PACK_CHARS,
  COMBINING_MARKS,
  NARROW_PUNCTUATION,
  NIKHAHIT,
  SARA_AM,
} from '../data/characterPacks';
import {
  getPenPresetConfig,
  type GlyphVariation,
  type HandwritingProfile,
  type PenPreset,
  type StrokeBounds,
  type StrokePoint,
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

function isFlatPressureStroke(points: StrokePoint[]): boolean {
  let minP = Infinity;
  let maxP = -Infinity;
  for (const pt of points) {
    const p = pt[2];
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
  }
  return maxP - minP < 0.05;
}

export function renderStrokeOutline(
  points: StrokePoint[],
  size: number,
  penPreset?: PenPreset
): number[][] {
  if (points.length === 0) return [];
  const config = getPenPresetConfig(penPreset);
  const safeSize = Math.max(0.4, size);

  if (points.length === 1) {
    const [x, y, p] = points[0];
    const dotPressure = config.thinning === 0 || !config.simulatePressure ? 0.5 : p;
    const dotStroke: StrokePoint[] = [
      [x, y, dotPressure],
      [x + 0.01, y + 0.01, dotPressure],
    ];
    return getStroke(dotStroke, {
      size: safeSize,
      thinning: config.thinning,
      smoothing: config.smoothing,
      streamline: config.streamline,
      simulatePressure: config.simulatePressure,
      last: true,
    });
  }

  const shouldNormalizePressure =
    config.thinning === 0 ||
    (!config.simulatePressure && isFlatPressureStroke(points));

  const strokeInput: StrokePoint[] = shouldNormalizePressure
    ? points.map(([x, y]) => [x, y, 0.5])
    : points;

  return getStroke(strokeInput, {
    size: safeSize,
    thinning: config.thinning,
    smoothing: config.smoothing,
    streamline: config.streamline,
    simulatePressure: config.simulatePressure,
    last: true,
    start: {
      taper: config.startTaper > 0 ? Math.max(0.25, safeSize * config.startTaper) : 0,
      cap: true,
    },
    end: {
      taper: config.endTaper > 0 ? Math.max(0.35, safeSize * config.endTaper) : 0,
      cap: true,
    },
  });
}

export const MIN_OUTLINE_POINT_DISTANCE = 0.2;
export const COLLINEAR_TOLERANCE = 0.045;

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 10) / 10;
  if (Math.abs(rounded) < 0.05) return '0';
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/, '');
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq < 1e-6) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / abLenSq));
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

/**
 * Removes consecutive outline points closer than minDist units and lightly
 * prunes near-collinear interior points while preserving start, end, and
 * tight loop curve fidelity.
 */
function decimateOutlinePoints(
  outline: number[][],
  minDist = MIN_OUTLINE_POINT_DISTANCE,
  collinearTol = COLLINEAR_TOLERANCE
): number[][] {
  const len = outline.length;
  if (len <= 4) return outline;

  const minDistSq = minDist * minDist;
  const tolSq = collinearTol * collinearTol;
  const spaced: number[][] = [outline[0]];
  let prev = outline[0];

  for (let i = 1; i < len - 1; i++) {
    const curr = outline[i];
    const dx = curr[0] - prev[0];
    const dy = curr[1] - prev[1];
    if (dx * dx + dy * dy >= minDistSq) {
      spaced.push(curr);
      prev = curr;
    }
  }

  const last = outline[len - 1];
  const ldx = last[0] - spaced[spaced.length - 1][0];
  const ldy = last[1] - spaced[spaced.length - 1][1];
  if (ldx * ldx + ldy * ldy >= minDistSq * 0.25) {
    spaced.push(last);
  }

  if (spaced.length <= 4) {
    return spaced.length >= 3 ? spaced : outline;
  }

  // Light collinear pruning pass
  const kept: number[][] = [spaced[0]];
  for (let i = 1; i < spaced.length - 1; i++) {
    const a = kept[kept.length - 1];
    const b = spaced[i];
    const c = spaced[i + 1];
    const segLenSq = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2;
    if (segLenSq <= 9 && pointToSegmentDistSq(b[0], b[1], a[0], a[1], c[0], c[1]) <= tolSq) {
      continue;
    }
    kept.push(b);
  }
  kept.push(spaced[spaced.length - 1]);

  return kept.length >= 3 ? kept : spaced;
}

/**
 * Generates a compact explicit SVG path using only M, Q, and Z commands
 * (no chained Q shorthand) so both Canvas Path2D and pdf-lib drawSvgPath
 * parse the outline identically.
 */
export function getSvgPathFromStroke(outline: number[][], strokeWidth?: number): string {
  if (outline.length < 3) return '';

  const adaptiveMinDist =
    typeof strokeWidth === 'number' && Number.isFinite(strokeWidth) && strokeWidth > 0
      ? Math.max(0.05, Math.min(0.22, strokeWidth * 0.18))
      : MIN_OUTLINE_POINT_DISTANCE;
  const adaptiveCollinearTol =
    typeof strokeWidth === 'number' && Number.isFinite(strokeWidth) && strokeWidth > 0
      ? Math.max(0.015, Math.min(COLLINEAR_TOLERANCE, strokeWidth * 0.04))
      : COLLINEAR_TOLERANCE;

  const simplified = decimateOutlinePoints(outline, adaptiveMinDist, adaptiveCollinearTol);
  const len = simplified.length;
  if (len < 3) return '';

  const parts: string[] = [];
  const first = simplified[0];
  const last = simplified[len - 1];
  const startX = (first[0] + last[0]) / 2;
  const startY = (first[1] + last[1]) / 2;

  parts.push(`M${fmt(startX)} ${fmt(startY)}`);

  for (let i = 0; i < len; i++) {
    const curr = simplified[i];
    const next = simplified[(i + 1) % len];
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    parts.push(`Q${fmt(curr[0])} ${fmt(curr[1])} ${fmt(midX)} ${fmt(midY)}`);
  }

  parts.push('Z');
  return parts.join('');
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

const ALL_PACK_CHARS_SET = new Set(ALL_PACK_CHARS);

export function hasCleanStrokeFallback(char: string): boolean {
  return char === NIKHAHIT || COMBINING_MARKS.has(char);
}

export function isKnownPackChar(char: string): boolean {
  return ALL_PACK_CHARS_SET.has(char) || hasCleanStrokeFallback(char);
}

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

  // Never draw tofu rectangle/cross fallback glyphs for unsupported symbols or emoji
  if (!ALL_PACK_CHARS_SET.has(char)) {
    return {
      id: `skip-${char}`,
      slotIndex: 0,
      strokes: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      advanceWidth: 0,
      createdAt: new Date().toISOString(),
    };
  }

  // Keep existing faint placeholder fallback untouched for known untrained pack characters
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
