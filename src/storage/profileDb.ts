import type { HandwritingProfile } from '../types/handwriting';

const DB_NAME = 'handwriting-studio-db';
const DB_VERSION = 1;
const STORE_NAME = 'profiles';
const DEFAULT_KEY = 'default';

export function createEmptyProfile(): HandwritingProfile {
  return {
    version: 1,
    id: 'default-profile',
    name: 'ลายมือของฉัน (My Handwriting)',
    updatedAt: new Date().toISOString(),
    glyphs: {},
  };
}

function openProfileDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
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

export async function loadProfile(): Promise<HandwritingProfile> {
  try {
    const db = await openProfileDb();
    return await new Promise<HandwritingProfile>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(DEFAULT_KEY);
      req.onsuccess = () => {
        db.close();
        if (req.result && typeof req.result === 'object') {
          resolve(req.result as HandwritingProfile);
        } else {
          resolve(createEmptyProfile());
        }
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error('Failed to read profile from IndexedDB'));
      };
    });
  } catch {
    return createEmptyProfile();
  }
}

export async function saveProfile(profile: HandwritingProfile): Promise<void> {
  const payload: HandwritingProfile = {
    ...profile,
    updatedAt: new Date().toISOString(),
  };
  try {
    const db = await openProfileDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(payload, DEFAULT_KEY);
      req.onsuccess = () => {
        db.close();
        resolve();
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error('Failed to save profile to IndexedDB'));
      };
    });
  } catch {
    // Gracefully continue in environments without IndexedDB persistence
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
