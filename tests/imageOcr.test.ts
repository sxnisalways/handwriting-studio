import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudioWriter } from '../src/components/StudioWriter';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import {
  GEMINI_API_KEY_STORAGE_KEY,
  clearSavedGeminiKey,
  computeScaledDimensions,
  extractTextFromImageWithGemini,
  loadSavedGeminiKey,
  saveGeminiKey,
  stripMarkdownCodeFences,
} from '../src/engine/imageOcr';

describe('imageOcr — localStorage API key helpers', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearSavedGeminiKey();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('saves, loads (trimmed), and clears the Gemini API key under the exact storage key', () => {
    expect(loadSavedGeminiKey()).toBe('');

    saveGeminiKey('  AIzaFakeTestKey12345  ');
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBe('AIzaFakeTestKey12345');
    expect(loadSavedGeminiKey()).toBe('AIzaFakeTestKey12345');

    clearSavedGeminiKey();
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBeNull();
    expect(loadSavedGeminiKey()).toBe('');
  });

  it('clears stored key when saving an empty/whitespace string', () => {
    saveGeminiKey('AIzaFakeTestKeyABC');
    expect(loadSavedGeminiKey()).toBe('AIzaFakeTestKeyABC');

    saveGeminiKey('   ');
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBeNull();
    expect(loadSavedGeminiKey()).toBe('');
  });

  it('falls back safely when localStorage throws (e.g. private browsing)', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });

    expect(() => saveGeminiKey('AIzaFallbackOnly')).not.toThrow();
    expect(loadSavedGeminiKey()).toBe('AIzaFallbackOnly');
    expect(() => clearSavedGeminiKey()).not.toThrow();
    expect(loadSavedGeminiKey()).toBe('');
  });
});

describe('imageOcr — scaling and markdown fence stripping', () => {
  it('scales longest edge down to <= maxDim while preserving aspect ratio', () => {
    expect(computeScaledDimensions(3200, 1600, 1600)).toEqual({ width: 1600, height: 800 });
    expect(computeScaledDimensions(1800, 2400, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(computeScaledDimensions(1024, 768, 1600)).toEqual({ width: 1024, height: 768 });
  });

  it('strips accidental outer markdown code fences while keeping Thai line breaks', () => {
    const fenced = '```text\nบรรทัดที่ 1\n- รายการ A\n- รายการ B\n```';
    expect(stripMarkdownCodeFences(fenced)).toBe('บรรทัดที่ 1\n- รายการ A\n- รายการ B');
  });
});

describe('imageOcr — extractTextFromImageWithGemini', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('throws a clear Thai error and does not call fetch when API key is missing', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as typeof fetch;

    await expect(
      extractTextFromImageWithGemini({
        apiKey: '   ',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow(/Gemini API Key/);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('parses successful Gemini Flash OCR output and strips accidental code fences', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```\nสรุปบทเรียนภาษาไทย\n- ข้อที่ 1: x + y = 10\n- ข้อที่ 2: ภาษาไทยชัดเจน 100%\n```',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    globalThis.fetch = mockFetch as typeof fetch;

    const result = await extractTextFromImageWithGemini({
      apiKey: 'AIzaMockedKey',
      base64: 'aGVsbG8=',
      mimeType: 'image/jpeg',
    });

    expect(result).toBe(
      'สรุปบทเรียนภาษาไทย\n- ข้อที่ 1: x + y = 10\n- ข้อที่ 2: ภาษาไทยชัดเจน 100%'
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toContain('gemini-2.5-flash:generateContent?key=AIzaMockedKey');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    expect(body.contents[0].parts[1].inline_data).toEqual({
      mime_type: 'image/jpeg',
      data: 'aGVsbG8=',
    });
  });

  it('returns clear Thai error messages for HTTP 401 and HTTP 403', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 })
    ) as typeof fetch;

    await expect(
      extractTextFromImageWithGemini({
        apiKey: 'bad-key',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow(/HTTP 401/);

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Forbidden' } }), { status: 403 })
    ) as typeof fetch;

    await expect(
      extractTextFromImageWithGemini({
        apiKey: 'forbidden-key',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow(/HTTP 403/);
  });

  it('returns clear Thai error messages for HTTP 429 and HTTP 5xx', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 })
    ) as typeof fetch;

    await expect(
      extractTextFromImageWithGemini({
        apiKey: 'rate-limited',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow(/HTTP 429/);

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Server error' } }), { status: 503 })
    ) as typeof fetch;

    await expect(
      extractTextFromImageWithGemini({
        apiKey: 'server-down',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow(/HTTP 503/);
  });

  it('returns clear Thai error when candidate text is empty', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '   ' }] } }] }), {
        status: 200,
      })
    ) as typeof fetch;

    await expect(
      extractTextFromImageWithGemini({
        apiKey: 'valid-key',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow(/ไม่พบข้อความ/);
  });

  it('handles aborted requests and network offline errors in Thai', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      extractTextFromImageWithGemini({
        apiKey: 'valid-key',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
        signal: controller.signal,
      })
    ).rejects.toThrow(/ยกเลิก/);

    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')) as typeof fetch;
    await expect(
      extractTextFromImageWithGemini({
        apiKey: 'valid-key',
        base64: 'AAAA',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow(/เชื่อมต่อ Gemini API/);
  });
});

describe('StudioWriter + ImageToTextPanel — UI integration (AC-3)', () => {
  const originalFetch = globalThis.fetch;
  const originalImage = globalThis.Image;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalPath2D = globalThis.Path2D;
  let setTransformSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.localStorage.clear();
    clearSavedGeminiKey();
    setTransformSpy = vi.fn();

    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver;

    globalThis.Path2D = class MockPath2D {
      constructor(_d?: string) {}
    } as unknown as typeof Path2D;

    URL.createObjectURL = vi.fn(() => 'blob:mock-ocr-preview');
    URL.revokeObjectURL = vi.fn();

    globalThis.Image = class MockImage {
      naturalWidth = 800;
      naturalHeight = 600;
      width = 800;
      height = 600;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    } as unknown as typeof Image;

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      return {
        fillStyle: '#FFFFFF',
        strokeStyle: '#000000',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        globalAlpha: 1,
        setTransform: setTransformSpy,
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        arc: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        setLineDash: vi.fn(),
        fillText: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    });

    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
    );
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    globalThis.Image = originalImage;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    globalThis.ResizeObserver = originalResizeObserver;
    globalThis.Path2D = originalPath2D;
    vi.restoreAllMocks();
  });

  it('opens OCR panel, validates missing key, extracts mocked text, and supports Replace and Append', async () => {
    const profile = createSampleProfile();
    render(
      React.createElement(StudioWriter, {
        profile,
        activeSource: 'demo',
        onJumpToTrainChar: () => {},
      })
    );

    const toggleBtn = screen.getByTestId('toggle-ocr-panel-btn');
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('ocr-panel')).toBeTruthy();

    // Missing key validation without calling fetch
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as typeof fetch;
    fireEvent.click(screen.getByTestId('ocr-extract-btn'));
    expect(screen.getByTestId('ocr-error-msg').textContent).toMatch(/Gemini API Key/);
    expect(fetchSpy).not.toHaveBeenCalled();

    // API key masked input + Show/Hide + Save
    const keyInput = screen.getByTestId('ocr-api-key-input') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    fireEvent.click(screen.getByTestId('ocr-toggle-key-btn'));
    expect(keyInput.type).toBe('text');
    fireEvent.change(keyInput, { target: { value: 'AIzaUiTestKey' } });
    fireEvent.click(screen.getByTestId('ocr-save-key-btn'));
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBe('AIzaUiTestKey');

    // Upload image and verify preview + compressed dimensions
    const fileInput = screen.getByTestId('ocr-file-input');
    const mockFile = new File(['mock-bytes'], 'ipad-note.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [mockFile] } });

    await waitFor(() => {
      expect(screen.getByTestId('ocr-preview-card')).toBeTruthy();
      expect(screen.getByTestId('ocr-image-dimensions').textContent).toContain('800 × 600 px');
    });

    // Mock Gemini OCR extraction
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'ข้อความจากภาพ OCR\nบรรทัดที่สอง' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as typeof fetch;

    fireEvent.click(screen.getByTestId('ocr-extract-btn'));
    await waitFor(() => {
      expect((screen.getByTestId('ocr-result-textarea') as HTMLTextAreaElement).value).toBe(
        'ข้อความจากภาพ OCR\nบรรทัดที่สอง'
      );
    });

    const writerTextarea = screen.getByTestId('writer-textarea') as HTMLTextAreaElement;
    const rendersBeforeApply = setTransformSpy.mock.calls.length;

    // Replace action
    fireEvent.click(screen.getByTestId('ocr-replace-btn'));
    expect(writerTextarea.value).toBe('ข้อความจากภาพ OCR\nบรรทัดที่สอง');
    expect(setTransformSpy.mock.calls.length).toBeGreaterThan(rendersBeforeApply);

    const rendersAfterReplace = setTransformSpy.mock.calls.length;

    // Append action
    fireEvent.click(screen.getByTestId('ocr-append-btn'));
    expect(writerTextarea.value).toBe(
      'ข้อความจากภาพ OCR\nบรรทัดที่สอง\nข้อความจากภาพ OCR\nบรรทัดที่สอง'
    );
    expect(setTransformSpy.mock.calls.length).toBeGreaterThan(rendersAfterReplace);

    // Close panel cleanly
    fireEvent.click(screen.getByTestId('ocr-close-btn'));
    expect(screen.queryByTestId('ocr-panel')).toBeNull();
  });
});
