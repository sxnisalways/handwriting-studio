import { describe, expect, it } from 'vitest';
import {
  VariationPicker,
  computeBaselineDrift,
  computeGlyphJitter,
  createSeededRng,
} from '../src/engine/humanizer';
import { layoutDocument } from '../src/engine/layoutEngine';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import { DEFAULT_HUMANIZER_SETTINGS, DEFAULT_WRITER_SETTINGS } from '../src/types/handwriting';

describe('humanizer — anti-repeat variation picker and deterministic seeding', () => {
  it('never picks the same variation index twice in a row when 2+ variations exist', () => {
    const rng = createSeededRng(12345);
    const picker = new VariationPicker();

    for (const count of [2, 3, 5]) {
      picker.reset();
      let prev = -1;
      for (let i = 0; i < 200; i++) {
        const picked = picker.pick('ก', count, rng);
        expect(picked).toBeGreaterThanOrEqual(0);
        expect(picked).toBeLessThan(count);
        if (i > 0) {
          expect(picked).not.toBe(prev);
        }
        prev = picked;
      }
    }
  });

  it('produces identical deterministic RNG sequences and layout output for the same seed', () => {
    const rngA = createSeededRng(998877);
    const rngB = createSeededRng(998877);
    const seqA = Array.from({ length: 20 }, () => rngA());
    const seqB = Array.from({ length: 20 }, () => rngB());
    expect(seqA).toEqual(seqB);

    const profile = createSampleProfile();
    const text = 'ทดสอบความเหมือนของหน้าจอและไฟล์ PDF ที่ส่งออก กกก ขขข น้ำ ขึ้น';
    const layout1 = layoutDocument(text, profile, DEFAULT_WRITER_SETTINGS, {
      ...DEFAULT_HUMANIZER_SETTINGS,
      seed: 424242,
    });
    const layout2 = layoutDocument(text, profile, DEFAULT_WRITER_SETTINGS, {
      ...DEFAULT_HUMANIZER_SETTINGS,
      seed: 424242,
    });
    const layoutDifferent = layoutDocument(text, profile, DEFAULT_WRITER_SETTINGS, {
      ...DEFAULT_HUMANIZER_SETTINGS,
      seed: 777111,
    });

    expect(layout1).toEqual(layout2);

    const rotations1 = layout1.pages[0].lines[0].glyphs.map((g) => g.rotationDeg);
    const rotationsDiff = layoutDifferent.pages[0].lines[0].glyphs.map((g) => g.rotationDeg);
    expect(rotations1).not.toEqual(rotationsDiff);
  });

  it('respects user jitter slider bounds and zero baseline drift', () => {
    const rng = createSeededRng(555);
    const settings = {
      seed: 555,
      sizeJitter: 10,
      tiltJitter: 5,
      spacingJitter: 12,
      baselineDrift: 0,
    };

    for (let i = 0; i < 100; i++) {
      const jitter = computeGlyphJitter(rng, settings);
      expect(jitter.sizeScale).toBeGreaterThanOrEqual(0.9);
      expect(jitter.sizeScale).toBeLessThanOrEqual(1.1);
      expect(jitter.rotationDeg).toBeGreaterThanOrEqual(-5);
      expect(jitter.rotationDeg).toBeLessThanOrEqual(5);
      expect(jitter.spacingScale).toBeGreaterThanOrEqual(0.88);
      expect(jitter.spacingScale).toBeLessThanOrEqual(1.12);
    }

    expect(computeBaselineDrift(0.35, 1.2, 1.1, 0)).toBe(0);
    expect(Math.abs(computeBaselineDrift(0.5, 0.8, 1.2, 100))).toBeLessThanOrEqual(0.15);
  });
});
