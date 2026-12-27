import type { HumanizerSettings } from '../types/handwriting';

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
}

export function computeGlyphJitter(
  rng: () => number,
  settings: HumanizerSettings
): GlyphJitter {
  const sizeRatio = clamp(settings.sizeJitter, 0, 10) / 100;
  const maxTilt = clamp(settings.tiltJitter, 0, 5);
  const spacingRatio = clamp(settings.spacingJitter, 0, 12) / 100;

  return {
    sizeScale: 1 + (rng() * 2 - 1) * sizeRatio,
    rotationDeg: (rng() * 2 - 1) * maxTilt,
    spacingScale: 1 + (rng() * 2 - 1) * spacingRatio,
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
