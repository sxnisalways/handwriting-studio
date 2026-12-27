import type {
  BackupReason,
  HandwritingProfile,
  ProfileBackupSnapshot,
} from '../types/handwriting';

const DB_NAME = 'handwriting-studio-db';
const DB_VERSION = 1;
const STORE_NAME = 'profiles';
export const DEFAULT_PROFILE_KEY = 'default';
export const BACKUP_SNAPSHOT_KEY = 'backup_latest';

// Fallback in-memory store used only when IndexedDB is unavailable (e.g. non-browser unit tests)
const memoryFallbackStore = new Map<string, unknown>();

export function createEmptyProfile(): HandwritingProfile {
  return {
    version: 1,
    id: 'default-profile',
    name: 'ลายมือของฉัน (My Handwriting)',
    updatedAt: new Date().toISOString(),
    glyphs: {},
  };
}

export function countSavedGlyphs(profile: HandwritingProfile): number {
  return Object.values(profile.glyphs).filter((vars) => Array.isArray(vars) && vars.length > 0)
    .length;
}

export function cloneProfile(profile: HandwritingProfile): HandwritingProfile {
  const clonedGlyphs: HandwritingProfile['glyphs'] = {};
  for (const [char, vars] of Object.entries(profile.glyphs)) {
    clonedGlyphs[char] = vars.map((v) => ({
      ...v,
      bounds: { ...v.bounds },
      strokes: v.strokes.map((s) => s.map((pt) => [pt[0], pt[1], pt[2]])),
    }));
  }
  return {
    ...profile,
    glyphs: clonedGlyphs,
  };
}

export function clearMemoryFallbackForTests(): void {
  memoryFallbackStore.clear();
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openProfileDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB is not available in this environment'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  if (!hasIndexedDb()) {
    return memoryFallbackStore.get(key) as T | undefined;
  }
  const db = await openProfileDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(key);
    req.onsuccess = () => {
      db.close();
      resolve(req.result as T | undefined);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error(`Failed to read key "${key}" from IndexedDB`));
    };
  });
}

async function idbPut(key: string, value: unknown): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.set(key, value);
    return;
  }
  const db = await openProfileDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(value, key);
    req.onsuccess = () => {
      db.close();
      resolve();
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error(`Failed to write key "${key}" to IndexedDB`));
    };
  });
}

async function idbDelete(key: string): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.delete(key);
    return;
  }
  const db = await openProfileDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(key);
    req.onsuccess = () => {
      db.close();
      resolve();
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error(`Failed to delete key "${key}" from IndexedDB`));
    };
  });
}

export async function loadProfile(): Promise<HandwritingProfile> {
  try {
    const result = await idbGet<HandwritingProfile>(DEFAULT_PROFILE_KEY);
    if (result && typeof result === 'object' && result.glyphs) {
      return result;
    }
    return createEmptyProfile();
  } catch {
    return createEmptyProfile();
  }
}

export async function saveProfile(profile: HandwritingProfile): Promise<void> {
  const payload: HandwritingProfile = {
    ...cloneProfile(profile),
    updatedAt: new Date().toISOString(),
  };
  try {
    await idbPut(DEFAULT_PROFILE_KEY, payload);
  } catch {
    // Gracefully continue in environments without IndexedDB persistence
  }
}

export async function saveBackupSnapshot(
  profile: HandwritingProfile,
  reason: BackupReason = 'manual'
): Promise<ProfileBackupSnapshot> {
  const snapshot: ProfileBackupSnapshot = {
    savedAt: new Date().toISOString(),
    reason,
    glyphCount: countSavedGlyphs(profile),
    profile: cloneProfile(profile),
  };
  try {
    await idbPut(BACKUP_SNAPSHOT_KEY, snapshot);
  } catch {
    // Gracefully continue in environments without IndexedDB persistence
  }
  return snapshot;
}

export async function loadBackupSnapshot(): Promise<ProfileBackupSnapshot | null> {
  try {
    const result = await idbGet<ProfileBackupSnapshot>(BACKUP_SNAPSHOT_KEY);
    if (
      result &&
      typeof result === 'object' &&
      typeof result.savedAt === 'string' &&
      result.profile &&
      typeof result.profile === 'object' &&
      result.profile.glyphs
    ) {
      return {
        ...result,
        glyphCount:
          typeof result.glyphCount === 'number'
            ? result.glyphCount
            : countSavedGlyphs(result.profile),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function clearBackupSnapshot(): Promise<void> {
  try {
    await idbDelete(BACKUP_SNAPSHOT_KEY);
  } catch {
    // Ignore errors when clearing backup snapshot
  }
}

export function exportProfileJson(profile: HandwritingProfile): string {
  return JSON.stringify(profile, null, 2);
}

export function downloadProfileJson(profile: HandwritingProfile): void {
  const json = exportProfileJson(profile);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `handwriting-profile-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function importProfileJson(jsonText: string): HandwritingProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('ไฟล์ JSON ไม่ถูกต้อง (Invalid JSON format)');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('โครงสร้างโปรไฟล์ไม่ถูกต้อง (Invalid profile object)');
  }

  const candidate = parsed as Partial<HandwritingProfile>;
  if (candidate.version !== 1 || !candidate.glyphs || typeof candidate.glyphs !== 'object') {
    throw new Error('รองรับเฉพาะไฟล์ Handwriting Studio version 1 (Unsupported profile version)');
  }

  const sanitizedGlyphs: HandwritingProfile['glyphs'] = {};
  for (const [char, variations] of Object.entries(candidate.glyphs)) {
    if (!Array.isArray(variations)) continue;
    const valid = variations.filter(
      (v) =>
        v &&
        typeof v === 'object' &&
        typeof v.slotIndex === 'number' &&
        Array.isArray(v.strokes) &&
        v.bounds &&
        typeof v.advanceWidth === 'number'
    );
    if (valid.length > 0) {
      sanitizedGlyphs[char] = valid.slice(0, 5);
    }
  }

  return {
    version: 1,
    id: typeof candidate.id === 'string' && candidate.id ? candidate.id : 'imported-profile',
    name: typeof candidate.name === 'string' && candidate.name ? candidate.name : 'โปรไฟล์ที่นำเข้า',
    updatedAt: new Date().toISOString(),
    glyphs: sanitizedGlyphs,
  };
}

export async function clearPackWithBackup(
  currentProfile: HandwritingProfile,
  packChars: string[]
): Promise<{ nextProfile: HandwritingProfile; backup: ProfileBackupSnapshot | null; removedCount: number }> {
  const backup =
    countSavedGlyphs(currentProfile) >= 1
      ? await saveBackupSnapshot(currentProfile, 'clear-pack')
      : null;

  const charSet = new Set(packChars);
  const nextGlyphs: HandwritingProfile['glyphs'] = {};
  let removedCount = 0;

  for (const [char, vars] of Object.entries(currentProfile.glyphs)) {
    if (charSet.has(char)) {
      if (vars.length > 0) removedCount += 1;
    } else {
      nextGlyphs[char] = vars;
    }
  }

  const nextProfile: HandwritingProfile = {
    ...currentProfile,
    updatedAt: new Date().toISOString(),
    glyphs: nextGlyphs,
  };
  await saveProfile(nextProfile);
  return { nextProfile, backup, removedCount };
}

export async function resetAllWithBackup(
  currentProfile: HandwritingProfile
): Promise<{ nextProfile: HandwritingProfile; backup: ProfileBackupSnapshot | null }> {
  const backup =
    countSavedGlyphs(currentProfile) >= 1
      ? await saveBackupSnapshot(currentProfile, 'reset-all')
      : null;

  const nextProfile = createEmptyProfile();
  await saveProfile(nextProfile);
  return { nextProfile, backup };
}

export async function importProfileWithBackup(
  currentProfile: HandwritingProfile,
  importedProfile: HandwritingProfile
): Promise<{ nextProfile: HandwritingProfile; backup: ProfileBackupSnapshot | null }> {
  const backup =
    countSavedGlyphs(currentProfile) >= 1
      ? await saveBackupSnapshot(currentProfile, 'import-json')
      : null;

  const nextProfile: HandwritingProfile = {
    ...cloneProfile(importedProfile),
    updatedAt: new Date().toISOString(),
  };
  await saveProfile(nextProfile);
  return { nextProfile, backup };
}

export async function restoreFromBackupSnapshot(
  snapshot: ProfileBackupSnapshot
): Promise<HandwritingProfile> {
  const restored: HandwritingProfile = {
    ...cloneProfile(snapshot.profile),
    updatedAt: new Date().toISOString(),
  };
  await saveProfile(restored);
  return restored;
}

