import { describe, expect, it } from 'vitest';
import { NIKHAHIT, SARA_AA } from '../src/data/characterPacks';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import {
  DEEP_DESCENDER_LOWER_VOWEL_DROP_RATIO,
  TALL_ASCENDER_LEFT_SHIFT_RATIO,
  clusterThaiText,
  segmentThaiWords,
  shapeCluster,
  wrapParagraphClusters,
  type GlyphMetrics,
} from '../src/engine/thaiShaper';

const profile = createSampleProfile();

function getProfileMetrics(char: string): GlyphMetrics {
  const vars = profile.glyphs[char];
  if (!vars || vars.length === 0) {
    return {
      bounds: { minX: 0, minY: -0.9, maxX: 0.5, maxY: 0, width: 0.5, height: 0.9 },
      advanceWidth: 0.65,
    };
  }
  return {
    bounds: vars[0].bounds,
    advanceWidth: vars[0].advanceWidth,
  };
}

describe('thaiShaper — clustering and collision avoidance', () => {
  it('clusters ที่, ขึ้น, and น้ำ cleanly including Sara Am decomposition', () => {
    const thi = clusterThaiText('ที่');
    expect(thi).toHaveLength(1);
    expect(thi[0].base).toBe('ท');
    expect(thi[0].upperVowel).toBe('ี');
    expect(thi[0].toneMark).toBe('่');

    const khuen = clusterThaiText('ขึ้น');
    expect(khuen).toHaveLength(2);
    expect(khuen[0].base).toBe('ข');
    expect(khuen[0].upperVowel).toBe('ึ');
    expect(khuen[0].toneMark).toBe('้');
    expect(khuen[1].base).toBe('น');

    const nam = clusterThaiText('น้ำ');
    expect(nam).toHaveLength(1);
    expect(nam[0].base).toBe('น');
    expect(nam[0].upperVowel).toBe(NIKHAHIT);
    expect(nam[0].toneMark).toBe('้');
    expect(nam[0].followingVowel).toBe(SARA_AA);
    expect(nam[0].fromSaraAm).toBe(true);
  });

  it('shifts upper vowels and tone marks left by ~12% on tall-ascender consonants (ป, ฝ, ฟ, ฬ)', () => {
    for (const ch of ['ป', 'ฝ', 'ฟ', 'ฬ']) {
      const cluster = clusterThaiText(`${ch}ี้`)[0];
      const shaped = shapeCluster(cluster, getProfileMetrics);
      const baseWidth = Math.max(0.32, getProfileMetrics(ch).bounds.width);
      const expectedShift = -TALL_ASCENDER_LEFT_SHIFT_RATIO * baseWidth;

      expect(shaped.tallAscenderShiftApplied).toBe(true);
      const upper = shaped.marks.find((m) => m.role === 'upper');
      const tone = shaped.marks.find((m) => m.role === 'tone');
      expect(upper).toBeDefined();
      expect(tone).toBeDefined();
      expect(upper!.anchorShiftX).toBeCloseTo(expectedShift, 3);
      expect(tone!.anchorShiftX).toBeCloseTo(expectedShift, 3);
    }

    // Non-tall consonant must not shift
    const normalShaped = shapeCluster(clusterThaiText('บี้')[0], getProfileMetrics);
    expect(normalShaped.tallAscenderShiftApplied).toBe(false);
    expect(normalShaped.marks.find((m) => m.role === 'upper')!.anchorShiftX).toBe(0);
  });

  it('drops lower vowels (ุ, ู) downward on deep-descender consonants (ฎ, ฏ)', () => {
    const normalCluster = clusterThaiText('ดุ')[0];
    const normalShaped = shapeCluster(normalCluster, getProfileMetrics);
    const normalLower = normalShaped.marks.find((m) => m.role === 'lower')!;
    const normalPlacedTop = getProfileMetrics('ุ').bounds.minY + normalLower.dy;

    for (const ch of ['ฎ', 'ฏ']) {
      for (const vowel of ['ุ', 'ู']) {
        const shaped = shapeCluster(clusterThaiText(`${ch}${vowel}`)[0], getProfileMetrics);
        expect(shaped.deepDescenderDropApplied).toBe(true);
        const lower = shaped.marks.find((m) => m.role === 'lower')!;
        const placedTop = getProfileMetrics(vowel).bounds.minY + lower.dy;
        expect(placedTop).toBeGreaterThanOrEqual(
          normalPlacedTop + DEEP_DESCENDER_LOWER_VOWEL_DROP_RATIO - 0.001
        );
      }
    }
  });

  it('lifts tone mark cleanly above upper vowel on ที่, ขึ้น, and น้ำ', () => {
    const unstacked = shapeCluster(clusterThaiText('ท่')[0], getProfileMetrics);
    const unstackedTone = unstacked.marks.find((m) => m.role === 'tone')!;
    const unstackedToneTop = getProfileMetrics('่').bounds.minY + unstackedTone.dy;

    for (const word of ['ที่', 'ขึ้น', 'น้ำ']) {
      const cluster = clusterThaiText(word)[0];
      const shaped = shapeCluster(cluster, getProfileMetrics);
      expect(shaped.toneStackedAboveUpper).toBe(true);

      const upper = shaped.marks.find((m) => m.role === 'upper')!;
      const tone = shaped.marks.find((m) => m.role === 'tone')!;
      const upperMetrics = getProfileMetrics(upper.char);
      const toneMetrics = getProfileMetrics(tone.char);

      const upperPlacedTop = upperMetrics.bounds.minY + upper.dy;
      const tonePlacedBottom = toneMetrics.bounds.maxY + tone.dy;
      const tonePlacedTop = toneMetrics.bounds.minY + tone.dy;

      // In y-down coordinates, tone bottom must sit strictly above (less than) upper vowel top
      expect(tonePlacedBottom).toBeLessThan(upperPlacedTop);
      if (word === 'ที่') {
        expect(tonePlacedTop).toBeLessThan(unstackedToneTop);
      }
    }
  });

  it('wraps Thai paragraphs via Intl.Segmenter without splitting Thai words mid-word', () => {
    const sentence = 'การเขียนภาษาไทยด้วยมือบนหน้ากระดาษครีมช่วยให้จดจำเนื้อหาได้อย่างเป็นธรรมชาติ';
    const expectedWords = segmentThaiWords(sentence).filter((w) => w.trim().length > 0);
    expect(expectedWords.length).toBeGreaterThan(5);

    const maxWidth = 10; // Force multiple wrapped lines
    const lines = wrapParagraphClusters(sentence, maxWidth, () => 0.75);
    expect(lines.length).toBeGreaterThan(2);

    const lineStrings = lines.map((line) => line.map((c) => c.raw).join(''));
    // Rejoined text matches original (modulo stripped leading/trailing whitespace)
    expect(lineStrings.join('')).toBe(sentence);

    // Every segmented word appears intact on a single line (never split across two lines)
    for (const word of expectedWords) {
      const foundIntact = lineStrings.some((line) => line.includes(word));
      expect(foundIntact).toBe(true);
    }
  });
});
