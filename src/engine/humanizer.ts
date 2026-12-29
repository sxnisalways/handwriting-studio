import {
  DEFAULT_HUMANIZER_SETTINGS,
  type HumanizerSettings,
  type StrokePoint,
} from '../types/handwriting';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Mulberry32 deterministic PRNG — guarantees identical on-screen preview
 * and exported Vector PDF for a given seed.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Anti-repeat variation picker: never selects the same index twice in a row
 * for the same character whenever 2 or more variations exist.
 */
export function pickNonRepeatingIndex(
  char: string,
  variationCount: number,
  lastPickedMap: Map<string, number>,
  rng: () => number
): number {
  if (variationCount <= 1) {
    lastPickedMap.set(char, 0);
    return 0;
  }

  const prev = lastPickedMap.get(char);
  let chosen: number;

  if (prev === undefined || prev < 0 || prev >= variationCount) {
    chosen = Math.floor(rng() * variationCount) % variationCount;
  } else {
    const offset = Math.floor(rng() * (variationCount - 1)) % (variationCount - 1);
    chosen = (prev + 1 + offset) % variationCount;
  }

  lastPickedMap.set(char, chosen);
  return chosen;
}

export class VariationPicker {
  private readonly lastPicked = new Map<string, number>();

  pick(char: string, variationCount: number, rng: () => number): number {
    return pickNonRepeatingIndex(char, variationCount, this.lastPicked, rng);
  }

  reset(): void {
    this.lastPicked.clear();
  }
}

export interface GlyphJitter {
  sizeScale: number;
  rotationDeg: number;
  spacingScale: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  strokeWidthScale: number;
}

export const MAX_MICRO_MORPH_XHEIGHT_RATIO = 0.05; // ±5% of x-height at 100
export const MAX_SLANT_MOMENTUM_ALPHA = 0.78;
export const MAX_MARGIN_WANDER_PT = 2.5;
export const MAX_LINE_SLOPE_PT = 1.8;

export function getSlantMomentumAlpha(slantMomentumPercent?: number): number {
  const val = slantMomentumPercent ?? DEFAULT_HUMANIZER_SETTINGS.slantMomentum ?? 55;
  return (clamp(val, 0, 100) / 100) * MAX_SLANT_MOMENTUM_ALPHA;
}

/**
 * Tracks correlated AR(1) wrist slant momentum within a word and softly decays
 * across spaces and line breaks.
 */
export class SlantMomentumTracker {
  private prevTiltDeg = 0;

  next(sampleTiltDeg: number, maxTiltDeg: number, slantMomentumPercent?: number): number {
    const alpha = getSlantMomentumAlpha(slantMomentumPercent);
    const blended = alpha * this.prevTiltDeg + (1 - alpha) * sampleTiltDeg;
    const clamped = clamp(blended, -maxTiltDeg, maxTiltDeg);
    this.prevTiltDeg = clamped;
    return clamped;
  }

  decaySpace(): void {
    this.prevTiltDeg *= 0.35;
  }

  decayLineBreak(): void {
    this.prevTiltDeg *= 0.25;
  }

  reset(): void {
    this.prevTiltDeg = 0;
  }
}

export function computeGlyphJitter(
  rng: () => number,
  settings: HumanizerSettings,
  slantTracker?: SlantMomentumTracker
): GlyphJitter {
  const sizeRatio = clamp(settings.sizeJitter, 0, 10) / 100;
  const maxTilt = clamp(settings.tiltJitter, 0, 5);
  const spacingRatio = clamp(settings.spacingJitter, 0, 12) / 100;
  const morphStrength =
    clamp(settings.microMorph ?? DEFAULT_HUMANIZER_SETTINGS.microMorph ?? 55, 0, 100) / 100;

  const sampleTilt = (rng() * 2 - 1) * maxTilt;
  const rotationDeg = slantTracker
    ? slantTracker.next(sampleTilt, maxTilt, settings.slantMomentum)
    : sampleTilt;

  const sizeScale = 1 + (rng() * 2 - 1) * sizeRatio;
  const spacingScale = 1 + (rng() * 2 - 1) * spacingRatio;

  // Humanizer v3: subtle independent aspect ratio, horizontal shear, and stroke thickness variance
  const aspectAmpX = Math.max(sizeRatio * 0.5, morphStrength * 0.05);
  const aspectAmpY = Math.max(sizeRatio * 0.4, morphStrength * 0.04);
  const scaleX = clamp(sizeScale * (1 + (rng() * 2 - 1) * aspectAmpX), 0.88, 1.12);
  const scaleY = clamp(sizeScale * (1 + (rng() * 2 - 1) * aspectAmpY), 0.88, 1.12);

  const shearAmp =
    maxTilt > 0 || morphStrength > 0
      ? Math.min(0.06, Math.max(morphStrength * 0.035, (maxTilt / 5) * 0.045))
      : 0;
  const shearFromSlant = maxTilt > 0 ? (rotationDeg / 5) * 0.025 : 0;
  const shearX = clamp(shearFromSlant + (rng() * 2 - 1) * shearAmp, -0.06, 0.06);

  const strokeWidthScale = clamp(1 + (rng() * 2 - 1) * 0.06 * morphStrength, 0.94, 1.06);

  return {
    sizeScale,
    rotationDeg,
    spacingScale,
    scaleX,
    scaleY,
    shearX,
    strokeWidthScale,
  };
}

/**
 * Smooth low-frequency sinusoidal 2D displacement along normalized stroke arc-length t.
 * Strictly bounded to ±5% of x-height at microMorph=100 (~±2.75% at default 55).
 */
export function applyMicroMorph(
  strokes: StrokePoint[][],
  seed: number,
  microMorphPercent?: number
): StrokePoint[][] {
  const raw = microMorphPercent ?? DEFAULT_HUMANIZER_SETTINGS.microMorph ?? 55;
  const strength = clamp(raw, 0, 100) / 100;
  if (strength === 0) {
    return strokes;
  }

  const maxAmp = MAX_MICRO_MORPH_XHEIGHT_RATIO * strength;
  const rng = createSeededRng(seed >>> 0);

  return strokes.map((stroke) => {
    const len = stroke.length;
    if (len <= 1) {
      return stroke.map(([x, y, p]) => [x, y, p] as StrokePoint);
    }

    const cumDist: number[] = new Array(len);
    cumDist[0] = 0;
    for (let i = 1; i < len; i++) {
      const dx = stroke[i][0] - stroke[i - 1][0];
      const dy = stroke[i][1] - stroke[i - 1][1];
      cumDist[i] = cumDist[i - 1] + Math.hypot(dx, dy);
    }
    const totalLen = cumDist[len - 1];
    if (totalLen < 1e-6) {
      return stroke.map(([x, y, p]) => [x, y, p] as StrokePoint);
    }

    const fx = 0.6 + rng() * 0.9;
    const fy = 0.6 + rng() * 0.9;
    const px1 = rng() * Math.PI * 2;
    const py1 = rng() * Math.PI * 2;
    const px2 = rng() * Math.PI * 2;
    const py2 = rng() * Math.PI * 2;

    return stroke.map(([x, y, p], i) => {
      const t = cumDist[i] / totalLen;
      const angleX = t * Math.PI * 2 * fx;
      const angleY = t * Math.PI * 2 * fy;
      const offsetX =
        (0.72 * Math.sin(angleX + px1) + 0.28 * Math.sin(angleX * 0.52 + px2)) * maxAmp;
      const offsetY =
        (0.72 * Math.sin(angleY + py1) + 0.28 * Math.sin(angleY * 0.52 + py2)) * maxAmp;
      return [x + offsetX, y + offsetY, p] as StrokePoint;
    });
  });
}

export interface MarginAndSlopeDrift {
  leftMarginOffsetPt: number;
  lineSlopeEndPt: number;
}

/**
 * Deterministic per-line left-margin wander (±2.5 pt at 100) and gentle
 * across-line slope drift (±1.8 pt from start to end at 100).
 */
export function computeMarginAndSlopeDrift(
  rng: () => number,
  marginDriftPercent?: number
): MarginAndSlopeDrift {
  const raw = marginDriftPercent ?? DEFAULT_HUMANIZER_SETTINGS.marginDrift ?? 30;
  const strength = clamp(raw, 0, 100) / 100;
  if (strength === 0) {
    return { leftMarginOffsetPt: 0, lineSlopeEndPt: 0 };
  }

  return {
    leftMarginOffsetPt: (rng() * 2 - 1) * MAX_MARGIN_WANDER_PT * strength,
    lineSlopeEndPt: (rng() * 2 - 1) * MAX_LINE_SLOPE_PT * strength,
  };
}

/**
 * Smooth low-frequency sinusoidal baseline wave per line.
 * Returns vertical offset in x-height units.
 */
export function computeBaselineDrift(
  xRatio: number,
  linePhase: number,
  lineFreq: number,
  baselineDriftPercent: number
): number {
  const strength = clamp(baselineDriftPercent, 0, 100) / 100;
  if (strength === 0) return 0;

  const wave =
    0.7 * Math.sin(xRatio * Math.PI * 2 * lineFreq + linePhase) +
    0.3 * Math.sin(xRatio * Math.PI * 2 * (lineFreq * 0.55) + linePhase * 1.7);

  return wave * strength * 0.14;
}

export function generateRandomSeed(): number {
  return Math.floor(Math.random() * 2_000_000_000) + 1;
}
