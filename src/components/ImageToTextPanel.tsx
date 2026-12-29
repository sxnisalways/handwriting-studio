import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Eye,
  EyeOff,
  ImageUp,
  KeyRound,
  Loader2,
  Plus,
  Replace,
  ScanText,
  Trash2,
  X,
} from 'lucide-react';
import {
  GEMINI_API_KEY_STORAGE_KEY,
  clearSavedGeminiKey,
  compressImageForOcr,
  extractTextFromImageWithGemini,
  loadSavedGeminiKey,
  saveGeminiKey,
  type CompressedOcrImage,
} from '../engine/imageOcr';

interface ImageToTextPanelProps {
  onReplaceText: (extractedText: string) => void;
  onAppendText: (extractedText: string) => void;
  onClose: () => void;
}

export const ImageToTextPanel: React.FC<ImageToTextPanelProps> = ({
  onReplaceText,
  onAppendText,
  onClose,
}) => {
  const fileInputId = useId();
  const apiKeyInputId = useId();
  const resultTextareaId = useId();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const [savedKey, setSavedKey] = useState<string>(() => loadSavedGeminiKey());
  const [apiKeyInput, setApiKeyInput] = useState<string>(() => loadSavedGeminiKey());
  const [showKey, setShowKey] = useState<boolean>(false);
  const [keyDetailsOpen, setKeyDetailsOpen] = useState<boolean>(() => !loadSavedGeminiKey());
  const [keyStatus, setKeyStatus] = useState<string>('');

  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [compressed, setCompressed] = useState<CompressedOcrImage | null>(null);
  const [isCompressing, setIsCompressing] = useState<boolean>(false);

  const [isExtracting, setIsExtracting] = useState<boolean>(false);
  const [extractedText, setExtractedText] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string>('');

  const revokeCurrentPreview = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokeCurrentPreview();
    };
  }, []);

  const processImageFile = async (file: File) => {
    setErrorMsg('');
    setStatusMsg('');
    setExtractedText('');

    if (!file.type.startsWith('image/')) {
      setErrorMsg('กรุณาเลือกหรือวางไฟล์รูปภาพเท่านั้น (PNG, JPEG, WEBP หรือ HEIC)');
      return;
    }

    revokeCurrentPreview();
    const nextPreview = URL.createObjectURL(file);
    previewUrlRef.current = nextPreview;
    setPreviewUrl(nextPreview);
    setSelectedFileName(file.name || 'clipboard-image.png');
    setCompressed(null);
    setIsCompressing(true);

    try {
      const result = await compressImageForOcr(file, 1600, 0.85);
      setCompressed(result);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'ไม่สามารถเตรียมรูปภาพสำหรับ OCR ได้'
      );
      setCompressed(null);
    } finally {
      setIsCompressing(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processImageFile(file);
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          await processImageFile(file);
          return;
        }
      }
    }
  };

  const handleRemoveImage = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsExtracting(false);
    revokeCurrentPreview();
    setPreviewUrl(null);
    setSelectedFileName('');
    setCompressed(null);
    setExtractedText('');
    setErrorMsg('');
    setStatusMsg('');
  };

  const handleSaveKey = () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setKeyStatus('กรุณากรอก Gemini API Key ก่อนกดบันทึก');
      return;
    }
    saveGeminiKey(trimmed);
    setSavedKey(trimmed);
    setApiKeyInput(trimmed);
    setKeyStatus('บันทึกคีย์ลงในเบราว์เซอร์นี้แล้ว');
    setErrorMsg('');
  };

  const handleClearKey = () => {
    clearSavedGeminiKey();
    setSavedKey('');
    setApiKeyInput('');
    setShowKey(false);
    setKeyStatus('ลบ Gemini API Key ออกจากเบราว์เซอร์นี้แล้ว');
  };

  const handleExtract = async () => {
    setErrorMsg('');
    setStatusMsg('');

    const activeKey = apiKeyInput.trim() || savedKey.trim();
    if (!activeKey) {
      setKeyDetailsOpen(true);
      setErrorMsg('กรุณากรอก Gemini API Key ก่อนกดดึงข้อความจากรูป (คีย์จะถูกเก็บเฉพาะในเบราว์เซอร์นี้)');
      return;
    }

    if (!compressed) {
      setErrorMsg('กรุณาเลือกรูปภาพหรือวางภาพหน้าจอก่อนกดดึงข้อความ');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsExtracting(true);

    try {
      const text = await extractTextFromImageWithGemini({
        apiKey: activeKey,
        base64: compressed.base64,
        mimeType: compressed.mimeType,
        signal: controller.signal,
      });
      setExtractedText(text);
      setStatusMsg(`ดึงข้อความสำเร็จ (${Array.from(text).length} ตัวอักษร) — ตรวจสอบและแก้ไขได้ก่อนนำไปใช้`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'เกิดข้อผิดพลาดระหว่างดึงข้อความจากรูปภาพ'
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setIsExtracting(false);
    }
  };

  const handleCancelExtract = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsExtracting(false);
    setStatusMsg('ยกเลิกการดึงข้อความแล้ว');
  };

  const handleApplyReplace = () => {
    if (!extractedText.trim()) return;
    onReplaceText(extractedText);
    setStatusMsg('แทนที่ข้อความใน Studio Writer แล้ว');
  };

  const handleApplyAppend = () => {
    if (!extractedText.trim()) return;
    onAppendText(extractedText);
    setStatusMsg('ต่อท้ายข้อความใน Studio Writer แล้ว');
  };

  return (
    <div
      data-testid="ocr-panel"
      onPaste={(e) => {
        void handlePaste(e);
      }}
      className="mb-3 min-w-0 space-y-3 rounded-xl border border-[#C7D4EC] bg-[#F4F7FC] p-3 text-xs text-[#1F2430]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ScanText className="h-4 w-4 shrink-0 text-[#1A3C8B]" aria-hidden="true" />
          <h3 className="text-xs font-bold text-[#1A3C8B] sm:text-sm">
            สแกนรูปเป็นลายมือ (Gemini Flash OCR)
          </h3>
        </div>
        <button
          type="button"
          data-testid="ocr-close-btn"
          onClick={onClose}
          aria-label="ปิดแผง OCR"
          className="touch-control inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border border-[#D8D0C0] bg-white px-2 py-1 text-xs font-semibold text-[#5C6472] transition hover:bg-[#F1EDE4] hover:text-[#1F2430]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <span>ปิด</span>
        </button>
      </div>

      {/* Image Upload + Clipboard Paste Zone */}
      <div className="space-y-2 rounded-xl border border-dashed border-[#B7C7E6] bg-white p-3">
        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor={fileInputId}
            className="touch-control inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#1A3C8B] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-[#153173]"
          >
            <ImageUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>เลือกรูป / ถ่ายภาพ</span>
          </label>
          <input
            ref={fileInputRef}
            id={fileInputId}
            data-testid="ocr-file-input"
            type="file"
            accept="image/*"
            onChange={(e) => {
              void handleFileChange(e);
            }}
            className="sr-only"
          />
          <span className="min-w-0 text-[11px] leading-snug text-[#5C6472]">
            รองรับกล้อง iPad คลังภาพ หรือกดวางภาพหน้าจอ (Paste) ในกรอบนี้ได้ทันที
          </span>
        </div>

        {/* Preview Thumbnail */}
        {previewUrl && (
          <div
            data-testid="ocr-preview-card"
            className="flex flex-wrap items-start gap-2.5 rounded-lg border border-[#E2DCD0] bg-[#FAF8F3] p-2"
          >
            <img
              src={previewUrl}
              alt={selectedFileName || 'ตัวอย่างรูปภาพสำหรับ OCR'}
              className="h-24 w-24 shrink-0 rounded-md border border-[#D8D0C0] bg-white object-contain"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="truncate font-semibold text-[#1F2430]">
                {selectedFileName || 'รูปภาพที่เลือก'}
              </p>
              {isCompressing ? (
                <p className="inline-flex items-center gap-1 text-[11px] text-[#5C6472]">
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  <span>กำลังย่อขนาดรูปสำหรับส่ง OCR...</span>
                </p>
              ) : compressed ? (
                <p
                  data-testid="ocr-image-dimensions"
                  className="text-[11px] text-[#5C6472]"
                >
                  ขนาดหลังบีบอัด (JPEG): {compressed.width} × {compressed.height} px
                </p>
              ) : null}
              <button
                type="button"
                data-testid="ocr-remove-image-btn"
                onClick={handleRemoveImage}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                <span>ลบรูป</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Gemini API Key Setup */}
      <details
        open={keyDetailsOpen}
        onToggle={(e) => setKeyDetailsOpen(e.currentTarget.open)}
        className="rounded-xl border border-[#D8D0C0] bg-white"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 font-semibold text-[#1F2430] [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-[#1A3C8B]" aria-hidden="true" />
            <span className="leading-snug">ตั้งค่า Gemini API Key (เก็บเฉพาะในเครื่องนี้)</span>
          </span>
          <span
            data-testid="ocr-key-badge"
            className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-semibold ${
              savedKey
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                : 'bg-amber-50 text-amber-800 border border-amber-200'
            }`}
          >
            {savedKey ? 'บันทึกแล้ว' : 'ยังไม่ตั้งค่า'}
          </span>
        </summary>

        <div className="space-y-2 border-t border-[#ECE7DC] px-3 py-2.5 text-[11px] text-[#4B5563]">
          <p className="leading-relaxed">
            วางคีย์จาก Google AI Studio เพื่อสแกนรูปเป็นข้อความภาษาไทยและอังกฤษ ระบบจะเก็บคีย์ไว้เฉพาะใน{' '}
            <code className="rounded bg-[#F1EDE4] px-1 py-0.5 text-[10px]">
              localStorage ({GEMINI_API_KEY_STORAGE_KEY})
            </code>{' '}
            ของเบราว์เซอร์นี้เท่านั้น และไม่ส่งคำขอหากไม่มีคีย์
          </p>

          <label htmlFor={apiKeyInputId} className="sr-only">
            Gemini API Key
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              id={apiKeyInputId}
              data-testid="ocr-api-key-input"
              type={showKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => {
                setApiKeyInput(e.target.value);
                setKeyStatus('');
              }}
              placeholder="วาง Gemini API Key (เช่น AIza...)"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 rounded-lg border border-[#D8D0C0] bg-[#FAF8F3] px-2.5 py-1.5 text-xs text-[#1F2430] outline-none focus:border-[#1A3C8B] focus:ring-2 focus:ring-[#1A3C8B]/15"
            />
            <button
              type="button"
              data-testid="ocr-toggle-key-btn"
              onClick={() => setShowKey((prev) => !prev)}
              aria-label={showKey ? 'ซ่อน API Key' : 'แสดง API Key'}
              className="touch-control inline-flex shrink-0 items-center justify-center rounded-lg border border-[#D8D0C0] bg-[#FAF8F3] px-2 py-1.5 text-[#1F2430] hover:bg-[#F1EDE4]"
            >
              {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="ocr-save-key-btn"
              onClick={handleSaveKey}
              className="inline-flex items-center gap-1 rounded-lg bg-[#166534] px-2.5 py-1 font-semibold text-white hover:bg-[#14532D]"
            >
              <Check className="h-3 w-3" aria-hidden="true" />
              <span>บันทึกคีย์</span>
            </button>
            <button
              type="button"
              data-testid="ocr-clear-key-btn"
              onClick={handleClearKey}
              className="inline-flex items-center gap-1 rounded-lg border border-[#D8D0C0] bg-white px-2.5 py-1 font-semibold text-[#5C6472] hover:bg-red-50 hover:text-red-700"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              <span>ล้างคีย์</span>
            </button>
            {keyStatus && (
              <span data-testid="ocr-key-status" className="text-[11px] font-medium text-[#166534]">
                {keyStatus}
              </span>
            )}
          </div>
        </div>
      </details>

      {/* Extract Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="ocr-extract-btn"
          disabled={isExtracting || isCompressing}
          onClick={() => {
            void handleExtract();
          }}
          className="touch-control inline-flex items-center gap-1.5 rounded-xl bg-[#1A3C8B] px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-[#153173] disabled:cursor-not-allowed disabled:opacity-55"
        >
          {isExtracting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <ScanText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{isExtracting ? 'กำลังดึงข้อความ...' : 'ดึงข้อความจากรูป'}</span>
        </button>

        {isExtracting && (
          <button
            type="button"
            data-testid="ocr-cancel-btn"
            onClick={handleCancelExtract}
            className="touch-control inline-flex items-center gap-1 rounded-xl border border-[#D8D0C0] bg-white px-3 py-1.5 text-xs font-semibold text-[#5C6472] hover:bg-[#F1EDE4]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            <span>ยกเลิก</span>
          </button>
        )}
      </div>

      {/* Error / Status Messages */}
      {errorMsg && (
        <div
          role="alert"
          data-testid="ocr-error-msg"
          className="flex items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] font-medium text-red-800"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden="true" />
          <span className="min-w-0 break-words">{errorMsg}</span>
        </div>
      )}

      {statusMsg && !errorMsg && (
        <div
          role="status"
          data-testid="ocr-status-msg"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-medium text-emerald-900"
        >
          {statusMsg}
        </div>
      )}

      {/* Editable Extracted Result + Replace/Append */}
      {extractedText && (
        <div data-testid="ocr-result-section" className="space-y-2 rounded-xl border border-[#D8D0C0] bg-white p-3">
          <label
            htmlFor={resultTextareaId}
            className="block text-[11px] font-bold text-[#1F2430]"
          >
            ผลลัพธ์ที่ดึงได้ (แก้ไขก่อนนำไปใช้ได้)
          </label>
          <textarea
            id={resultTextareaId}
            data-testid="ocr-result-textarea"
            rows={4}
            value={extractedText}
            onChange={(e) => setExtractedText(e.target.value)}
            className="w-full rounded-lg border border-[#D8D0C0] bg-[#FAF8F3] p-2.5 text-xs leading-relaxed text-[#1F2430] outline-none focus:border-[#1A3C8B] focus:ring-2 focus:ring-[#1A3C8B]/15"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="ocr-replace-btn"
              onClick={handleApplyReplace}
              className="touch-control inline-flex items-center gap-1.5 rounded-xl bg-[#1A3C8B] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#153173]"
            >
              <Replace className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>แทนที่ข้อความเดิม</span>
            </button>
            <button
              type="button"
              data-testid="ocr-append-btn"
              onClick={handleApplyAppend}
              className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#1A3C8B]/35 bg-[#E8EEF9] px-3 py-1.5 text-xs font-semibold text-[#1A3C8B] hover:bg-[#DCE6F7]"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>ต่อท้ายข้อความเดิม</span>
            </button>
          </div>
        </div>
      )}

      {/* Zero-Key Fallback Hint */}
      <p className="text-[11px] leading-relaxed text-[#5C6472]">
        ทิป: หากยังไม่ต้องการตั้งค่า API Key สามารถแตะค้างที่รูปบน iPad เพื่อคัดลอกด้วย{' '}
        <span className="font-semibold text-[#1F2430]">Live Text</span>{' '}
        แล้ววางลงในช่องข้อความด้านล่างได้ทันที
      </p>
    </div>
  );
};
