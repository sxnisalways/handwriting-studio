import { beforeEach, describe, expect, it } from 'vitest';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import { createGlyphVariationFromNormalized } from '../src/engine/strokeUtils';
import {
  clearBackupSnapshot,
  clearMemoryFallbackForTests,
  clearPackWithBackup,
  countSavedGlyphs,
  createEmptyProfile,
  importProfileWithBackup,
  loadBackupSnapshot,
  loadProfile,
  resetAllWithBackup,
  restoreFromBackupSnapshot,
  saveProfile,
} from '../src/storage/profileDb';
import type { HandwritingProfile } from '../src/types/handwriting';

function makeMiniProfile(chars: string[], id = 'my-real-profile'): HandwritingProfile {
  const base = createEmptyProfile();
  base.id = id;
  for (const ch of chars) {
    base.glyphs[ch] = [
      createGlyphVariationFromNormalized(
        ch,
        0,
        [[[0.05, -0.8, 0.5], [0.25, -0.4, 0.6], [0.4, 0, 0.5]]],
        `${ch}-v0`
      ),
    ];
  }
  return base;
}

describe('profileDb — non-destructive safety & auto-snapshot backup/restore', () => {
  beforeEach(() => {
    clearMemoryFallbackForTests();
  });

  it('keeps persisted default profile untouched when instantiating demo profile', async () => {
    const mine = makeMiniProfile(['ก', 'ข']);
    await saveProfile(mine);

    // Viewing demo creates an in-memory profile and never writes to default storage
    const demo = createSampleProfile();
    expect(countSavedGlyphs(demo)).toBeGreaterThan(100);

    const reloaded = await loadProfile();
    expect(reloaded.id).toBe('my-real-profile');
    expect(countSavedGlyphs(reloaded)).toBe(2);
    expect(Object.keys(reloaded.glyphs).sort()).toEqual(['ข', 'ก'].sort());
  });

  it('creates backup_latest before resetAll and recovers original glyphs on restore', async () => {
    const mine = makeMiniProfile(['ก', 'ข', 'A']);
    await saveProfile(mine);

    const { nextProfile, backup } = await resetAllWithBackup(mine);
    expect(countSavedGlyphs(nextProfile)).toBe(0);
    expect(countSavedGlyphs(await loadProfile())).toBe(0);

    expect(backup).not.toBeNull();
    expect(backup?.reason).toBe('reset-all');
    expect(backup?.glyphCount).toBe(3);

    const persistedBackup = await loadBackupSnapshot();
    expect(persistedBackup).not.toBeNull();
    expect(persistedBackup?.glyphCount).toBe(3);

    const restored = await restoreFromBackupSnapshot(persistedBackup!);
    expect(countSavedGlyphs(restored)).toBe(3);
    expect(countSavedGlyphs(await loadProfile())).toBe(3);
    expect(Object.keys(restored.glyphs).sort()).toEqual(['A', 'ข', 'ก'].sort());
  });

  it('creates backup_latest before clearPack and preserves glyphs from other packs', async () => {
    const mine = makeMiniProfile(['ก', 'ข', 'A', 'B']);
    await saveProfile(mine);

    const { nextProfile, backup, removedCount } = await clearPackWithBackup(mine, ['ก', 'ข']);
    expect(removedCount).toBe(2);
    expect(countSavedGlyphs(nextProfile)).toBe(2);
    expect(Object.keys(nextProfile.glyphs).sort()).toEqual(['A', 'B']);
    expect(backup?.reason).toBe('clear-pack');
    expect(backup?.glyphCount).toBe(4);

    const restored = await restoreFromBackupSnapshot((await loadBackupSnapshot())!);
    expect(countSavedGlyphs(restored)).toBe(4);
  });

  it('creates backup_latest before import overwrite and supports clearBackupSnapshot', async () => {
    const mine = makeMiniProfile(['ก', 'ข']);
    await saveProfile(mine);

    const incoming = makeMiniProfile(['Z'], 'imported-id');
    const { nextProfile, backup } = await importProfileWithBackup(mine, incoming);
    expect(nextProfile.id).toBe('imported-id');
    expect(countSavedGlyphs(nextProfile)).toBe(1);
    expect(backup?.reason).toBe('import-json');
    expect(backup?.glyphCount).toBe(2);

    await clearBackupSnapshot();
    expect(await loadBackupSnapshot()).toBeNull();
  });

  it('preserves all 136 legacy v1 characters verbatim while exposing 9 new punctuation slots and ฤ (AC-1)', async () => {
    const {
      ALL_PACK_CHARS,
      CORE_THAI_CHARS,
      DIGITS_AND_PUNCTUATION,
      THAI_VOWELS_AND_MARKS,
    } = await import('../src/data/characterPacks');
    const { exportProfileJson, importProfileJson } = await import('../src/storage/profileDb');

    const newPunct = ['!', '"', "'", '%', '+', '=', '&', 'ฯ', '฿'];
    expect(DIGITS_AND_PUNCTUATION).toHaveLength(27);
    expect(THAI_VOWELS_AND_MARKS).toHaveLength(23);
    expect(THAI_VOWELS_AND_MARKS[THAI_VOWELS_AND_MARKS.length - 1]).toBe('ฤ');
    expect(CORE_THAI_CHARS).toHaveLength(94);
    expect(ALL_PACK_CHARS).toHaveLength(146);
    expect(DIGITS_AND_PUNCTUATION.slice(-9)).toEqual(newPunct);

    const legacy145Chars = ALL_PACK_CHARS.filter((ch) => ch !== 'ฤ');
    expect(legacy145Chars).toHaveLength(145);

    const legacy136Chars = legacy145Chars.filter((ch) => !newPunct.includes(ch));
    expect(legacy136Chars).toHaveLength(136);

    const legacyProfile = makeMiniProfile(legacy136Chars, 'legacy-136-v1');
    const json = exportProfileJson(legacyProfile);
    const parsed = importProfileJson(json);

    expect(parsed.version).toBe(1);
    expect(parsed.id).toBe('legacy-136-v1');
    expect(countSavedGlyphs(parsed)).toBe(136);

    for (const ch of legacy136Chars) {
      expect(parsed.glyphs[ch]).toHaveLength(1);
      expect(parsed.glyphs[ch][0].strokes).toEqual(legacyProfile.glyphs[ch][0].strokes);
    }

    for (const ch of [...newPunct, 'ฤ']) {
      expect(parsed.glyphs[ch]).toBeUndefined();
    }

    // Verify 145-char legacy profile also imports verbatim and leaves ฤ empty and ready to train
    const legacy145Profile = makeMiniProfile(legacy145Chars, 'legacy-145-v1');
    const parsed145 = importProfileJson(exportProfileJson(legacy145Profile));
    expect(countSavedGlyphs(parsed145)).toBe(145);
    expect(parsed145.glyphs['ฤ']).toBeUndefined();

    // Also verify saving/reloading through profileDb preserves all 136 verbatim
    await saveProfile(parsed);
    const reloaded = await loadProfile();
    expect(countSavedGlyphs(reloaded)).toBe(136);
    for (const ch of [...newPunct, 'ฤ']) {
      expect(reloaded.glyphs[ch]).toBeUndefined();
    }
  });
});
