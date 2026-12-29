export const GEMINI_API_KEY_STORAGE_KEY = 'handwriting-studio-gemini-key';
export const GEMINI_OCR_MODEL = 'gemini-2.5-flash';
const GEMINI_GENERATE_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_OCR_MODEL}:generateContent`;

export interface CompressedOcrImage {
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
}

export interface ExtractTextFromImageParams {
  apiKey: string;
  base64: string;
  mimeType: string;
  signal?: AbortSignal;
}

const OCR_SYSTEM_PROMPT =
  'You are a strict verbatim OCR engine. Extract ALL visible text from the image exactly as written, including Thai, English, numbers, punctuation, and math symbols. Preserve original line breaks, paragraph spacing, and bullet lists (using "- "). Do NOT wrap the output in markdown code fences. Do NOT add explanations, translations, notes, or commentary.';

let memoryKeyFallback = '';

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadSavedGeminiKey(): string {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return memoryKeyFallback;
  }
  try {
    return storage.getItem(GEMINI_API_KEY_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return memoryKeyFallback;
  }
}

export function saveGeminiKey(key: string): void {
  const trimmed = key.trim();
  memoryKeyFallback = trimmed;
  const storage = getSafeLocalStorage();
  if (!storage) {
    return;
  }
  try {
    if (trimmed) {
      storage.setItem(GEMINI_API_KEY_STORAGE_KEY, trimmed);
    } else {
      storage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
    }
  } catch {
    // Fallback already updated in memory
  }
}

export function clearSavedGeminiKey(): void {
  memoryKeyFallback = '';
  const storage = getSafeLocalStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
  } catch {
    // Fallback already cleared in memory
  }
}

export function stripMarkdownCodeFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\r?\n([\s\S]*?)\r?\n?```$/);
  if (fencedMatch) {
    return fencedMatch[1].replace(/\r\n/g, '\n').trim();
  }
  return trimmed.replace(/\r\n/g, '\n');
}

export function computeScaledDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxDim = 1600
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(naturalWidth));
  const safeH = Math.max(1, Math.round(naturalHeight));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxDim) {
    return { width: safeW, height: safeH };
  }
  const scale = maxDim / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์รูปภาพได้ กรุณาลองเลือกไฟล์ PNG หรือ JPEG'));
    img.src = src;
  });
}

function dataUrlToBase64(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

export async function compressImageForOcr(
  file: File,
  maxDim = 1600,
  quality = 0.85
): Promise<CompressedOcrImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('กรุณาเลือกไฟล์รูปภาพเท่านั้น (PNG, JPEG, WEBP หรือ HEIC)');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const naturalWidth = img.naturalWidth || img.width;
    const naturalHeight = img.naturalHeight || img.height;
    if (!naturalWidth || !naturalHeight) {
      throw new Error('ไม่สามารถตรวจสอบขนาดรูปภาพได้');
    }

    const { width, height } = computeScaledDimensions(naturalWidth, naturalHeight, maxDim);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('เบราว์เซอร์ไม่รองรับ Canvas สำหรับย่อขนาดรูปภาพ');
    }

    // Fill white background so transparent PNGs compress cleanly to JPEG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const base64 = dataUrlToBase64(dataUrl);
    if (!base64) {
      throw new Error('ไม่สามารถแปลงรูปภาพเป็น JPEG ได้');
    }

    return {
      base64,
      mimeType: 'image/jpeg',
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
    finishReason?: string;
  }>;
  error?: {
    message?: string;
    code?: number;
  };
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

export async function extractTextFromImageWithGemini(
  params: ExtractTextFromImageParams
): Promise<string> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new Error('กรุณากรอก Gemini API Key ก่อนกดดึงข้อความจากรูป');
  }

  const base64 = params.base64.trim();
  if (!base64) {
    throw new Error('ไม่พบข้อมูลรูปภาพสำหรับส่งสแกน OCR');
  }

  if (params.signal?.aborted) {
    throw new Error('ยกเลิกการดึงข้อความจากรูปแล้ว');
  }

  const url = `${GEMINI_GENERATE_ENDPOINT}?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    system_instruction: {
      parts: [{ text: OCR_SYSTEM_PROMPT }],
    },
    contents: [
      {
        parts: [
          {
            text: 'Extract all visible text verbatim from this image. Preserve line breaks and bullet lists ("- "). Return only the extracted text.',
          },
          {
            inline_data: {
              mime_type: params.mimeType || 'image/jpeg',
              data: base64,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
    },
  };

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: params.signal,
    });
  } catch (err) {
    if (isAbortError(err)) {
      throw new Error('ยกเลิกการดึงข้อความจากรูปแล้ว');
    }
    throw new Error(
      'ไม่สามารถเชื่อมต่อ Gemini API ได้ กรุณาตรวจสอบอินเทอร์เน็ตหรือลองใหม่อีกครั้ง'
    );
  }

  if (!response.ok) {
    let apiErrorMsg = '';
    try {
      const errBody = (await response.json()) as GeminiGenerateContentResponse;
      apiErrorMsg = errBody?.error?.message?.trim() ?? '';
    } catch {
      // Ignore non-JSON error bodies
    }

    if (response.status === 400) {
      if (/api.?key/i.test(apiErrorMsg)) {
        throw new Error('Gemini API Key ไม่ถูกต้อง กรุณาตรวจสอบคีย์อีกครั้ง (HTTP 400)');
      }
      throw new Error(
        `คำขอ OCR ไม่ถูกต้อง (HTTP 400)${apiErrorMsg ? `: ${apiErrorMsg}` : ''}`
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `Gemini API Key ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน (HTTP ${response.status}) กรุณาตรวจสอบคีย์ใน Google AI Studio`
      );
    }
    if (response.status === 429) {
      throw new Error(
        'ใช้งานเกินโควตาหรือส่งคำขอถี่เกินไป (HTTP 429) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง'
      );
    }
    if (response.status >= 500) {
      throw new Error(
        `เซิร์ฟเวอร์ Gemini API ขัดข้องชั่วคราว (HTTP ${response.status}) กรุณาลองใหม่อีกครั้ง`
      );
    }
    throw new Error(
      `เกิดข้อผิดพลาดจาก Gemini API (HTTP ${response.status})${apiErrorMsg ? `: ${apiErrorMsg}` : ''}`
    );
  }

  let data: GeminiGenerateContentResponse;
  try {
    data = (await response.json()) as GeminiGenerateContentResponse;
  } catch {
    throw new Error('ไม่สามารถอ่านผลลัพธ์ JSON จาก Gemini API ได้');
  }

  const candidate = data.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  const rawCombined = parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('\n')
    .trim();

  const cleaned = stripMarkdownCodeFences(rawCombined);
  if (!cleaned) {
    throw new Error(
      'ไม่พบข้อความที่อ่านได้จากรูปภาพนี้ กรุณาลองใช้รูปที่คมชัดขึ้นหรือครอปให้ใกล้ข้อความมากขึ้น'
    );
  }

  return cleaned;
}
