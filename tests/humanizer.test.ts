import {
  ALL_PACK_CHARS,
  SAMPLE_THAI_PARAGRAPH,
} from '../src/data/characterPacks';
import { describe, expect, it } from 'vitest';
import {
  MAX_LINE_SLOPE_PT,
  MAX_MARGIN_WANDER_PT,
  SlantMomentumTracker,
  VariationPicker,
  applyMicroMorph,
  computeBaselineDrift,
  computeGlyphJitter,
  computeMarginAndSlopeDrift,
  createSeededRng,
} from '../src/engine/humanizer';
import { layoutDocument, layoutOverlayBox } from '../src/engine/layoutEngine';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import { getOpticalKerning } from '../src/engine/thaiShaper';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  type OverlayBox,
  type StrokePoint,
} from '../src/types/handwriting';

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

  it('covers all 146 pack characters with 3 variations and renders SAMPLE_THAI_PARAGRAPH with 0 fallbacks (AC-1)', () => {
    const demo = createSampleProfile();
    expect(ALL_PACK_CHARS).toHaveLength(146);
    for (const ch of ALL_PACK_CHARS) {
      expect(demo.glyphs[ch]).toBeDefined();
      expect(demo.glyphs[ch]).toHaveLength(3);
    }

    const layout = layoutDocument(
      SAMPLE_THAI_PARAGRAPH,
      demo,
      DEFAULT_WRITER_SETTINGS,
      DEFAULT_HUMANIZER_SETTINGS
    );
    expect(layout.missingChars).toEqual([]);
    const fallbackCount = layout.pages
      .flatMap((p) => p.lines)
      .flatMap((l) => l.glyphs)
      .filter((g) => g.isFallback).length;
    expect(fallbackCount).toBe(0);
  });

  it('applies deterministic bounded micro-morphing within ±5% of x-height (Humanizer v3 AC-2)', () => {
    const stroke: StrokePoint[][] = [
      Array.from({ length: 16 }, (_, i) => [i * 0.04, -i * 0.05, 0.5] as StrokePoint),
    ];

    expect(applyMicroMorph(stroke, 101, 0)).toEqual(stroke);

    const a = applyMicroMorph(stroke, 101, 100);
    const b = applyMicroMorph(stroke, 101, 100);
    const c = applyMicroMorph(stroke, 202, 100);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);

    for (let i = 0; i < stroke[0].length; i++) {
      expect(Math.abs(a[0][i][0] - stroke[0][i][0])).toBeLessThanOrEqual(0.05 + 1e-9);
      expect(Math.abs(a[0][i][1] - stroke[0][i][1])).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });

  it('produces correlated AR(1) slant momentum within a word and stays bounded (AC-3)', () => {
    const measureLag1 = (slantMomentum: number) => {
      const rng = createSeededRng(778899);
      const tracker = new SlantMomentumTracker();
      const series: number[] = [];
      for (let i = 0; i < 400; i++) {
        const sample = (rng() * 2 - 1) * 4;
        const val = tracker.next(sample, 4, slantMomentum);
        expect(Math.abs(val)).toBeLessThanOrEqual(4);
        series.push(val);
      }
      const mean = series.reduce((s, v) => s + v, 0) / series.length;
      let num = 0;
      let den = 0;
      for (let i = 0; i < series.length; i++) {
        den += (series[i] - mean) ** 2;
        if (i > 0) {
          num += (series[i] - mean) * (series[i - 1] - mean);
        }
      }
      return num / den;
    };

    const corrZero = measureLag1(0);
    const corrHigh = measureLag1(100);
    expect(Math.abs(corrZero)).toBeLessThan(0.2);
    expect(corrHigh).toBeGreaterThan(0.55);
  });

  it('keeps margin/line-slope drift bounded and clamps inside OverlayBox bounds (AC-3)', () => {
    const rng = createSeededRng(31415);
    expect(computeMarginAndSlopeDrift(rng, 0)).toEqual({
      leftMarginOffsetPt: 0,
      lineSlopeEndPt: 0,
    });

    for (let i = 0; i < 200; i++) {
      const d = computeMarginAndSlopeDrift(rng, 100);
      expect(Math.abs(d.leftMarginOffsetPt)).toBeLessThanOrEqual(MAX_MARGIN_WANDER_PT);
      expect(Math.abs(d.lineSlopeEndPt)).toBeLessThanOrEqual(MAX_LINE_SLOPE_PT);
    }

    const demo = createSampleProfile();
    const box: OverlayBox = {
      id: 'bounds-check',
      pageIndex: 0,
      xPt: 60,
      yPt: 100,
      widthPt: 220,
      heightPt: 60,
      text: 'ทดสอบขอบเขตกล่อง',
      fontSize: 16,
      lineHeight: 24,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
    };
    const res = layoutOverlayBox(box, demo, {
      ...DEFAULT_HUMANIZER_SETTINGS,
      marginDrift: 100,
      baselineDrift: 100,
    });
    expect(res.glyphs.length).toBeGreaterThan(0);
    for (const g of res.glyphs.filter((x) => x.role === 'base')) {
      expect(g.xPt).toBeGreaterThanOrEqual(box.xPt + 1.9);
      expect(g.baselineYPt).toBeLessThanOrEqual(box.yPt + box.heightPt);
    }
  });

  it('tightens leading-vowel and punctuation gaps with optical kerning enabled (AC-3)', () => {
    expect(getOpticalKerning('เ', 'ก', true)).toBeLessThan(0);
    expect(getOpticalKerning('แ', 'ม', true)).toBeLessThan(0);
    expect(getOpticalKerning('โ', 'ต', true)).toBeLessThan(0);
    expect(getOpticalKerning('ใ', 'จ', true)).toBeLessThan(0);
    expect(getOpticalKerning('ไ', 'ป', true)).toBeLessThan(0);
    expect(getOpticalKerning('(', 'A', true)).toBeLessThan(0);
    expect(getOpticalKerning('"', 'A', true)).toBeLessThan(0);
    expect(getOpticalKerning('ก', '!', true)).toBeLessThan(0);
    expect(getOpticalKerning('เ', 'ก', false)).toBe(0);

    const demo = createSampleProfile();
    const sample = 'เก แม่ โต ใจ ไป';
    const baseOpts = {
      ...DEFAULT_HUMANIZER_SETTINGS,
      sizeJitter: 0,
      tiltJitter: 0,
      spacingJitter: 0,
      baselineDrift: 0,
      marginDrift: 0,
      microMorph: 0,
      slantMomentum: 0,
    };
    const kernOn = layoutDocument(sample, demo, DEFAULT_WRITER_SETTINGS, {
      ...baseOpts,
      opticalKerning: true,
    });
    const kernOff = layoutDocument(sample, demo, DEFAULT_WRITER_SETTINGS, {
      ...baseOpts,
      opticalKerning: false,
    });

    const onBases = kernOn.pages[0].lines[0].glyphs.filter((g) => g.role === 'base');
    const offBases = kernOff.pages[0].lines[0].glyphs.filter((g) => g.role === 'base');
    // Second base glyph ('ก' after 'เ') must sit strictly closer with optical kerning ON
    expect(onBases[1].xPt - onBases[0].xPt).toBeLessThan(offBases[1].xPt - offBases[0].xPt);
  });

  it('applies softened optical kerning, TONE_STACK_GAP = 0.06, and natural letterSpacing', async () => {
    const { TONE_STACK_GAP } = await import('../src/engine/thaiShaper');
    expect(TONE_STACK_GAP).toBe(0.06);
    expect(getOpticalKerning('เ', 'ก', true)).toBeCloseTo(-0.045, 4);
    expect(getOpticalKerning('เ', 'ก', true)).toBeGreaterThan(-0.085);
    expect(getOpticalKerning('(', 'A', true)).toBeCloseTo(-0.035, 4);
    expect(getOpticalKerning('ก', '!', true)).toBeCloseTo(-0.03, 4);

    const demo = createSampleProfile();
    const sample = 'ทดสอบช่องไฟภาษาไทย';
    const fixedHumanizer = {
      ...DEFAULT_HUMANIZER_SETTINGS,
      sizeJitter: 0,
      tiltJitter: 0,
      spacingJitter: 0,
      baselineDrift: 0,
      marginDrift: 0,
      microMorph: 0,
      slantMomentum: 0,
    };

    const avgAdvance = (letterSpacing: number) => {
      const laid = layoutDocument(
        sample,
        demo,
        { ...DEFAULT_WRITER_SETTINGS, letterSpacing },
        fixedHumanizer
      );
      const bases = laid.pages[0].lines[0].glyphs.filter((g) => g.role === 'base');
      let sum = 0;
      for (let i = 1; i < bases.length; i++) {
        sum += bases[i].xPt - bases[i - 1].xPt;
      }
      return sum / (bases.length - 1);
    };

    const adv0 = avgAdvance(0);
    const adv10 = avgAdvance(10);
    const adv25 = avgAdvance(25);
    expect(adv10).toBeGreaterThan(adv0);
    expect(adv25).toBeGreaterThan(adv10);

    // Overlay mode also responds to letterSpacing
    const box: OverlayBox = {
      id: 'spacing-check',
      pageIndex: 0,
      xPt: 40,
      yPt: 80,
      widthPt: 450,
      heightPt: 100,
      text: sample,
      fontSize: 16,
      lineHeight: 28,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
    };
    const o0 = layoutOverlayBox(box, demo, fixedHumanizer, 0).glyphs.filter((g) => g.role === 'base');
    const o10 = layoutOverlayBox(box, demo, fixedHumanizer, 10).glyphs.filter((g) => g.role === 'base');
    expect(o10[o10.length - 1].xPt).toBeGreaterThan(o0[o0.length - 1].xPt);
  });

  it('nudges tone marks vertically with toneHeightOffset in both layoutDocument and layoutOverlayBox (AC-2)', () => {
    const demo = createSampleProfile();
    const sample = 'ที่ ขึ้น ฟื้น น้ำ';
    const fixedHumanizer = {
      ...DEFAULT_HUMANIZER_SETTINGS,
      sizeJitter: 0,
      tiltJitter: 0,
      spacingJitter: 0,
      baselineDrift: 0,
      marginDrift: 0,
      microMorph: 0,
      slantMomentum: 0,
    };

    // Paper Mode (layoutDocument): in y-down coords, -15 is lower (larger Y) than 0, +15 is higher (smaller Y) than 0
    const docNeg = layoutDocument(sample, demo, { ...DEFAULT_WRITER_SETTINGS, toneHeightOffset: -15 }, fixedHumanizer);
    const docZero = layoutDocument(sample, demo, { ...DEFAULT_WRITER_SETTINGS, toneHeightOffset: 0 }, fixedHumanizer);
    const docPos = layoutDocument(sample, demo, { ...DEFAULT_WRITER_SETTINGS, toneHeightOffset: 15 }, fixedHumanizer);

    const negTones = docNeg.pages[0].lines[0].glyphs.filter((g) => g.role === 'tone');
    const zeroTones = docZero.pages[0].lines[0].glyphs.filter((g) => g.role === 'tone');
    const posTones = docPos.pages[0].lines[0].glyphs.filter((g) => g.role === 'tone');
    expect(zeroTones.length).toBe(4);
    for (let i = 0; i < zeroTones.length; i++) {
      expect(negTones[i].baselineYPt).toBeGreaterThan(zeroTones[i].baselineYPt);
      expect(posTones[i].baselineYPt).toBeLessThan(zeroTones[i].baselineYPt);
    }

    // Base consonants and upper vowels remain unchanged
    const negBases = docNeg.pages[0].lines[0].glyphs.filter((g) => g.role === 'base');
    const zeroBases = docZero.pages[0].lines[0].glyphs.filter((g) => g.role === 'base');
    const posBases = docPos.pages[0].lines[0].glyphs.filter((g) => g.role === 'base');
    expect(negBases.map((g) => g.baselineYPt)).toEqual(zeroBases.map((g) => g.baselineYPt));
    expect(posBases.map((g) => g.baselineYPt)).toEqual(zeroBases.map((g) => g.baselineYPt));

    // Overlay Mode (layoutOverlayBox)
    const box: OverlayBox = {
      id: 'tone-offset-check',
      pageIndex: 0,
      xPt: 40,
      yPt: 80,
      widthPt: 450,
      heightPt: 120,
      text: sample,
      fontSize: 16,
      lineHeight: 28,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
    };
    const ovNeg = layoutOverlayBox(box, demo, fixedHumanizer, 10, -15).glyphs.filter((g) => g.role === 'tone');
    const ovZero = layoutOverlayBox(box, demo, fixedHumanizer, 10, 0).glyphs.filter((g) => g.role === 'tone');
    const ovPos = layoutOverlayBox(box, demo, fixedHumanizer, 10, 15).glyphs.filter((g) => g.role === 'tone');
    expect(ovZero.length).toBe(4);
    for (let i = 0; i < ovZero.length; i++) {
      expect(ovNeg[i].baselineYPt).toBeGreaterThan(ovZero[i].baselineYPt);
      expect(ovPos[i].baselineYPt).toBeLessThan(ovZero[i].baselineYPt);
    }
  });
});
