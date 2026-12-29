import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerDownLeft,
  FileDown,
  FilePlus2,
  FileText,
  FileUp,
  ImageDown,
  Plus,
  ScanText,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  SAMPLE_THAI_PARAGRAPH,
  findPackIdForChar,
} from '../data/characterPacks';
import { generateRandomSeed } from '../engine/humanizer';
import {
  A4_HEIGHT_PT,
  A4_WIDTH_PT,
  layoutDocument,
  layoutOverlayBox,
} from '../engine/layoutEngine';
import { sanitizeInputText } from '../engine/thaiShaper';
import {
  exportLayoutToVectorPdf,
  exportOverlayToVectorPdf,
  generateSampleWorksheetPdf,
  shareOrDownloadPdf,
} from '../engine/pdfExporter';
import {
  copyPngBlobToClipboard,
  renderLayoutPageToTransparentPngBlob,
  shareOrDownloadPng,
  splitTextIntoBlocks,
} from '../engine/pngExporter';
import { loadPdfDocument } from '../engine/pdfRenderer';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  INK_PRESETS,
  PEN_PRESETS,
  type CharacterPackId,
  type HandwritingProfile,
  type HumanizerSettings,
  type OverlayBox,
  type PaperTemplate,
  type ProfileSource,
  type WriterMode,
  type WriterSettings,
} from '../types/handwriting';
import { ConfirmDialog } from './ConfirmDialog';
import { ImageToTextPanel } from './ImageToTextPanel';
import { PagePreviewCanvas, type TapLineInfo } from './PagePreviewCanvas';
import { PdfOverlayCanvas } from './PdfOverlayCanvas';

interface StudioWriterProps {
  profile: HandwritingProfile;
  activeSource?: ProfileSource;
  onSwitchSource?: (source: ProfileSource) => void;
  onJumpToTrainChar: (packId: CharacterPackId, char: string) => void;
}

const PAPER_OPTIONS: { id: PaperTemplate; labelTh: string; labelEn: string }[] = [
  { id: 'lined-cream', labelTh: 'มีเส้น (ครีม)', labelEn: 'Lined Cream' },
  { id: 'lined-white', labelTh: 'มีเส้น (ขาว)', labelEn: 'Lined White' },
  { id: 'dotted', labelTh: 'จุดไข่ปลา', labelEn: 'Dotted' },
  { id: 'grid', labelTh: 'ตารางกริด', labelEn: 'Grid A4' },
  { id: 'cornell', labelTh: 'คอร์เนลล์', labelEn: 'Cornell' },
  { id: 'yellow-legal', labelTh: 'กระดาษเหลือง', labelEn: 'Yellow Legal' },
  { id: 'blank', labelTh: 'กระดาษเปล่า', labelEn: 'Blank A4' },
];

export const UI_SETTINGS_STORAGE_KEY = 'handwriting-studio-ui-settings-v1';

const VALID_PAPER_TEMPLATES = new Set<PaperTemplate>(PAPER_OPTIONS.map((p) => p.id));
const VALID_PEN_PRESETS = new Set(PEN_PRESETS.map((p) => p.id));

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampNumber(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function loadPersistedUiSettings(): {
  writerSettings: WriterSettings;
  humanizerSettings: HumanizerSettings;
} {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {
        writerSettings: { ...DEFAULT_WRITER_SETTINGS },
        humanizerSettings: { ...DEFAULT_HUMANIZER_SETTINGS },
      };
    }
    const raw = window.localStorage.getItem(UI_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        writerSettings: { ...DEFAULT_WRITER_SETTINGS },
        humanizerSettings: { ...DEFAULT_HUMANIZER_SETTINGS },
      };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return {
        writerSettings: { ...DEFAULT_WRITER_SETTINGS },
        humanizerSettings: { ...DEFAULT_HUMANIZER_SETTINGS },
      };
    }
    const obj = parsed as { writerSettings?: unknown; humanizerSettings?: unknown };
    const wsRaw =
      obj.writerSettings && typeof obj.writerSettings === 'object'
        ? (obj.writerSettings as Record<string, unknown>)
        : {};
    const hsRaw =
      obj.humanizerSettings && typeof obj.humanizerSettings === 'object'
        ? (obj.humanizerSettings as Record<string, unknown>)
        : {};

    const paperTemplate =
      typeof wsRaw.paperTemplate === 'string' &&
      VALID_PAPER_TEMPLATES.has(wsRaw.paperTemplate as PaperTemplate)
        ? (wsRaw.paperTemplate as PaperTemplate)
        : DEFAULT_WRITER_SETTINGS.paperTemplate;

    const inkColor =
      typeof wsRaw.inkColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(wsRaw.inkColor.trim())
        ? wsRaw.inkColor.trim()
        : DEFAULT_WRITER_SETTINGS.inkColor;

    const penPreset =
      typeof wsRaw.penPreset === 'string' &&
      VALID_PEN_PRESETS.has(wsRaw.penPreset as NonNullable<WriterSettings['penPreset']>)
        ? (wsRaw.penPreset as NonNullable<WriterSettings['penPreset']>)
        : DEFAULT_WRITER_SETTINGS.penPreset;

    const pageOrientation =
      wsRaw.pageOrientation === 'portrait' || wsRaw.pageOrientation === 'landscape'
        ? wsRaw.pageOrientation
        : DEFAULT_WRITER_SETTINGS.pageOrientation;

    const writerSettings: WriterSettings = {
      ...DEFAULT_WRITER_SETTINGS,
      paperTemplate,
      inkColor,
      penWidth: isFiniteNumber(wsRaw.penWidth)
        ? clampNumber(wsRaw.penWidth, 0.4, 4.0)
        : DEFAULT_WRITER_SETTINGS.penWidth,
      fontSize: isFiniteNumber(wsRaw.fontSize)
        ? clampNumber(wsRaw.fontSize, 8, 48)
        : DEFAULT_WRITER_SETTINGS.fontSize,
      lineHeight: isFiniteNumber(wsRaw.lineHeight)
        ? clampNumber(wsRaw.lineHeight, 14, 60)
        : DEFAULT_WRITER_SETTINGS.lineHeight,
      snapToLines:
        typeof wsRaw.snapToLines === 'boolean'
          ? wsRaw.snapToLines
          : DEFAULT_WRITER_SETTINGS.snapToLines,
      penPreset,
      pageOrientation,
      letterSpacing: isFiniteNumber(wsRaw.letterSpacing)
        ? clampNumber(wsRaw.letterSpacing, -10, 40)
        : DEFAULT_WRITER_SETTINGS.letterSpacing,
      toneHeightOffset: isFiniteNumber(wsRaw.toneHeightOffset)
        ? clampNumber(wsRaw.toneHeightOffset, -30, 30)
        : DEFAULT_WRITER_SETTINGS.toneHeightOffset,
      naturalWrap:
        typeof wsRaw.naturalWrap === 'boolean'
          ? wsRaw.naturalWrap
          : DEFAULT_WRITER_SETTINGS.naturalWrap,
    };

    const humanizerSettings: HumanizerSettings = {
      ...DEFAULT_HUMANIZER_SETTINGS,
      seed: isFiniteNumber(hsRaw.seed)
        ? Math.floor(Math.abs(hsRaw.seed)) || DEFAULT_HUMANIZER_SETTINGS.seed
        : DEFAULT_HUMANIZER_SETTINGS.seed,
      sizeJitter: isFiniteNumber(hsRaw.sizeJitter)
        ? clampNumber(hsRaw.sizeJitter, 0, 10)
        : DEFAULT_HUMANIZER_SETTINGS.sizeJitter,
      tiltJitter: isFiniteNumber(hsRaw.tiltJitter)
        ? clampNumber(hsRaw.tiltJitter, 0, 5)
        : DEFAULT_HUMANIZER_SETTINGS.tiltJitter,
      spacingJitter: isFiniteNumber(hsRaw.spacingJitter)
        ? clampNumber(hsRaw.spacingJitter, 0, 12)
        : DEFAULT_HUMANIZER_SETTINGS.spacingJitter,
      baselineDrift: isFiniteNumber(hsRaw.baselineDrift)
        ? clampNumber(hsRaw.baselineDrift, 0, 100)
        : DEFAULT_HUMANIZER_SETTINGS.baselineDrift,
      microMorph: isFiniteNumber(hsRaw.microMorph)
        ? clampNumber(hsRaw.microMorph, 0, 100)
        : DEFAULT_HUMANIZER_SETTINGS.microMorph,
      slantMomentum: isFiniteNumber(hsRaw.slantMomentum)
        ? clampNumber(hsRaw.slantMomentum, 0, 100)
        : DEFAULT_HUMANIZER_SETTINGS.slantMomentum,
      marginDrift: isFiniteNumber(hsRaw.marginDrift)
        ? clampNumber(hsRaw.marginDrift, 0, 100)
        : DEFAULT_HUMANIZER_SETTINGS.marginDrift,
      opticalKerning:
        typeof hsRaw.opticalKerning === 'boolean'
          ? hsRaw.opticalKerning
          : DEFAULT_HUMANIZER_SETTINGS.opticalKerning,
    };

    return { writerSettings, humanizerSettings };
  } catch {
    return {
      writerSettings: { ...DEFAULT_WRITER_SETTINGS },
      humanizerSettings: { ...DEFAULT_HUMANIZER_SETTINGS },
    };
  }
}

export function savePersistedUiSettings(
  writerSettings: WriterSettings,
  humanizerSettings: HumanizerSettings
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      UI_SETTINGS_STORAGE_KEY,
      JSON.stringify({ writerSettings, humanizerSettings })
    );
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export const StudioWriter: React.FC<StudioWriterProps> = ({
  profile,
  activeSource = 'mine',
  onSwitchSource,
  onJumpToTrainChar,
}) => {
  const [writerMode, setWriterMode] = useState<WriterMode>('paper');

  // Paper mode state (Phase 1 kept 100% intact)
  const [text, setText] = useState<string>(
    'สวัสดีครับ ยินดีต้อนรับสู่ Handwriting Studio!\nกดปุ่ม "ใส่ข้อความตัวอย่างภาษาไทย" เพื่อทดสอบการตัดคำ จัดหน้าหลายหน้า และส่งออก Vector PDF สำหรับ GoodNotes ได้ทันที'
  );
  const [writerSettings, setWriterSettings] = useState<WriterSettings>(
    () => loadPersistedUiSettings().writerSettings
  );
  const [humanizerSettings, setHumanizerSettings] = useState<HumanizerSettings>(
    () => loadPersistedUiSettings().humanizerSettings
  );

  useEffect(() => {
    savePersistedUiSettings(writerSettings, humanizerSettings);
  }, [writerSettings, humanizerSettings]);

  const [currentPageIdx, setCurrentPageIdx] = useState<number>(0);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportStatus, setExportStatus] = useState<string>('');
  const [isExportingSticker, setIsExportingSticker] = useState<boolean>(false);
  const [stickerStatus, setStickerStatus] = useState<string>('');
  const [showOcrPanel, setShowOcrPanel] = useState<boolean>(false);
  const [showClearConfirm, setShowClearConfirm] = useState<boolean>(false);
  const [quickEditLine, setQuickEditLine] = useState<{
    lineIndex: number;
    sourceStart: number;
    sourceEnd: number;
    text: string;
  } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const quickEditorRef = useRef<HTMLInputElement | null>(null);

  // PDF Overlay mode state (Phase 2)
  const pdfFileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfDestroyRef = useRef<(() => Promise<void>) | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfName, setPdfName] = useState<string>('');
  const [pdfPageCount, setPdfPageCount] = useState<number>(0);
  const [overlayPageIdx, setOverlayPageIdx] = useState<number>(0);
  const [overlayPageSizePt, setOverlayPageSizePt] = useState<{ widthPt: number; heightPt: number }>({
    widthPt: A4_WIDTH_PT,
    heightPt: A4_HEIGHT_PT,
  });
  const [overlayBoxes, setOverlayBoxes] = useState<OverlayBox[]>([]);
  const [selectedBoxId, setSelectedBoxId] = useState<string | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState<boolean>(false);
  const [overlayStatus, setOverlayStatus] = useState<string>('');
  const [overlayError, setOverlayError] = useState<string>('');
  const [isExportingOverlay, setIsExportingOverlay] = useState<boolean>(false);

  const layout = useMemo(
    () => layoutDocument(text, profile, writerSettings, humanizerSettings),
    [text, profile, writerSettings, humanizerSettings]
  );

  const textBlocks = useMemo(() => splitTextIntoBlocks(text), [text]);

  const safePageIdx = Math.min(currentPageIdx, Math.max(0, layout.pageCount - 1));
  const activePage = layout.pages[safePageIdx] ?? layout.pages[0];

  const selectedBox = useMemo(
    () => overlayBoxes.find((b) => b.id === selectedBoxId) ?? null,
    [overlayBoxes, selectedBoxId]
  );

  const selectedBoxLayout = useMemo(
    () => (selectedBox ? layoutOverlayBox(selectedBox, profile, humanizerSettings) : null),
    [selectedBox, profile, humanizerSettings]
  );

  const boxesOnCurrentPage = useMemo(
    () => overlayBoxes.filter((b) => b.pageIndex === overlayPageIdx),
    [overlayBoxes, overlayPageIdx]
  );

  const handleInsertSample = () => {
    setText(SAMPLE_THAI_PARAGRAPH);
    setQuickEditLine(null);
    setCurrentPageIdx(0);
    setExportStatus('');
  };

  const handleOcrReplaceText = (extractedText: string) => {
    setText(extractedText);
    setQuickEditLine(null);
    setCurrentPageIdx(0);
    setExportStatus('');
  };

  const handleOcrAppendText = (extractedText: string) => {
    setText((prev) =>
      prev.trim() ? `${prev.replace(/\s+$/, '')}\n${extractedText}` : extractedText
    );
    setQuickEditLine(null);
    setCurrentPageIdx(0);
    setExportStatus('');
  };

  const handleConfirmClearText = () => {
    setText('');
    setQuickEditLine(null);
    setCurrentPageIdx(0);
    setExportStatus('');
    setShowClearConfirm(false);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const handleTapPreviewPosition = (charIndex: number, lineInfo: TapLineInfo) => {
    const sanitized = sanitizeInputText(text);
    const safeStart = Math.max(0, Math.min(lineInfo.sourceStart, sanitized.length));
    const safeEnd = Math.max(safeStart, Math.min(lineInfo.sourceEnd, sanitized.length));
    const safeCaret = Math.max(safeStart, Math.min(charIndex, safeEnd));
    const lineSlice = sanitized.slice(safeStart, safeEnd);

    if (sanitized !== text) {
      setText(sanitized);
    }

    setQuickEditLine({
      lineIndex: lineInfo.lineIndex,
      sourceStart: safeStart,
      sourceEnd: safeEnd,
      text: lineSlice,
    });

    const ta = textareaRef.current;
    if (ta) {
      ta.focus();
      try {
        ta.setSelectionRange(safeCaret, safeCaret);
      } catch {
        // Ignore if selection range fails on unsupported element state
      }
      const lineBefore = sanitized.slice(0, safeCaret).split('\n').length - 1;
      const totalLines = Math.max(1, sanitized.split('\n').length);
      const targetScrollTop = Math.max(
        0,
        (lineBefore / totalLines) * Math.max(0, ta.scrollHeight - ta.clientHeight)
      );
      if (typeof ta.scrollTo === 'function') {
        ta.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
      } else {
        ta.scrollTop = targetScrollTop;
      }
    }
  };

  const handleQuickEditChange = (nextLineText: string) => {
    if (!quickEditLine) return;
    const sanitizedCurrent = sanitizeInputText(text);
    const safeStart = Math.max(0, Math.min(quickEditLine.sourceStart, sanitizedCurrent.length));
    const safeEnd = Math.max(safeStart, Math.min(quickEditLine.sourceEnd, sanitizedCurrent.length));
    const updatedFull =
      sanitizedCurrent.slice(0, safeStart) + nextLineText + sanitizedCurrent.slice(safeEnd);
    setText(updatedFull);
    setQuickEditLine({
      lineIndex: quickEditLine.lineIndex,
      sourceStart: safeStart,
      sourceEnd: safeStart + nextLineText.length,
      text: nextLineText,
    });
  };

  const handleQuickEditBreakLine = () => {
    if (!quickEditLine) return;
    const inputEl = quickEditorRef.current;
    const caretPos =
      inputEl && typeof inputEl.selectionStart === 'number'
        ? inputEl.selectionStart
        : quickEditLine.text.length;
    const sanitizedCurrent = sanitizeInputText(text);
    const safeStart = Math.max(0, Math.min(quickEditLine.sourceStart, sanitizedCurrent.length));
    const safeEnd = Math.max(safeStart, Math.min(quickEditLine.sourceEnd, sanitizedCurrent.length));
    const splitPos = safeStart + Math.max(0, Math.min(caretPos, quickEditLine.text.length));
    const updatedFull =
      sanitizedCurrent.slice(0, splitPos) + '\n' + sanitizedCurrent.slice(splitPos);
    const newHead = sanitizedCurrent.slice(safeStart, splitPos);
    setText(updatedFull);
    setQuickEditLine({
      lineIndex: quickEditLine.lineIndex,
      sourceStart: safeStart,
      sourceEnd: Math.min(safeEnd, splitPos),
      text: newHead,
    });
    requestAnimationFrame(() => {
      quickEditorRef.current?.focus();
    });
  };

  const handleRerandomize = () => {
    setHumanizerSettings((prev) => ({ ...prev, seed: generateRandomSeed() }));
  };

  const handleExportPdf = async () => {
    setIsExporting(true);
    setExportStatus('');
    try {
      const pdfBytesOut = await exportLayoutToVectorPdf(layout, writerSettings);
      const outcome = await shareOrDownloadPdf(
        pdfBytesOut,
        `handwriting-studio-${layout.pageCount}p.pdf`
      );
      const kb = (pdfBytesOut.byteLength / 1024).toFixed(1);
      setExportStatus(
        outcome === 'shared'
          ? `แชร์ Vector PDF สำเร็จ (${layout.pageCount} หน้า, ${kb} KB)`
          : `ส่งออก Vector PDF สำเร็จ (${layout.pageCount} หน้า, ${kb} KB)`
      );
    } catch (err) {
      setExportStatus(
        `เกิดข้อผิดพลาดในการสร้าง PDF: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyPagePng = async () => {
    if (!activePage) return;
    setIsExportingSticker(true);
    setStickerStatus('');
    try {
      const blob = await renderLayoutPageToTransparentPngBlob(activePage, writerSettings, 4);
      const result = await copyPngBlobToClipboard(blob);
      if (result === 'copied') {
        setStickerStatus(
          `คัดลอกสติกเกอร์หน้า ${safePageIdx + 1} (PNG โปร่งใส 4x) แล้ว — กด Paste ใน GoodNotes ได้เลย`
        );
      } else {
        await shareOrDownloadPng(blob, `handwriting-page-${safePageIdx + 1}.png`);
        setStickerStatus(
          `เบราว์เซอร์ไม่รองรับคัดลอกรูป จึงบันทึกไฟล์หน้า ${safePageIdx + 1} (PNG โปร่งใส) แทนแล้ว`
        );
      }
    } catch (err) {
      setStickerStatus(
        `สร้าง PNG โปร่งใสไม่สำเร็จ: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsExportingSticker(false);
    }
  };

  const handleDownloadPagePng = async () => {
    if (!activePage) return;
    setIsExportingSticker(true);
    setStickerStatus('');
    try {
      const blob = await renderLayoutPageToTransparentPngBlob(activePage, writerSettings, 4);
      await shareOrDownloadPng(blob, `handwriting-page-${safePageIdx + 1}.png`);
      const kb = (blob.size / 1024).toFixed(1);
      setStickerStatus(`บันทึกสติกเกอร์หน้า ${safePageIdx + 1} (PNG โปร่งใส, ${kb} KB) สำเร็จ`);
    } catch (err) {
      setStickerStatus(
        `บันทึก PNG โปร่งใสไม่สำเร็จ: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsExportingSticker(false);
    }
  };

  const handleCopyBlockPng = async (blockText: string, idx: number) => {
    setIsExportingSticker(true);
    setStickerStatus('');
    try {
      const blockLayout = layoutDocument(blockText, profile, writerSettings, humanizerSettings);
      const blob = await renderLayoutPageToTransparentPngBlob(
        blockLayout.pages[0],
        writerSettings,
        4
      );
      const result = await copyPngBlobToClipboard(blob);
      if (result === 'copied') {
        setStickerStatus(
          `คัดลอกบล็อกที่ ${idx + 1} (PNG โปร่งใส 4x) แล้ว — กด Paste ใน GoodNotes ได้เลย`
        );
      } else {
        await shareOrDownloadPng(blob, `handwriting-block-${idx + 1}.png`);
        setStickerStatus(
          `เบราว์เซอร์ไม่รองรับคัดลอกรูป จึงบันทึกไฟล์บล็อกที่ ${idx + 1} (PNG โปร่งใส) แทนแล้ว`
        );
      }
    } catch (err) {
      setStickerStatus(
        `สร้าง PNG บล็อกที่ ${idx + 1} ไม่สำเร็จ: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsExportingSticker(false);
    }
  };

  const handleDownloadBlockPng = async (blockText: string, idx: number) => {
    setIsExportingSticker(true);
    setStickerStatus('');
    try {
      const blockLayout = layoutDocument(blockText, profile, writerSettings, humanizerSettings);
      const blob = await renderLayoutPageToTransparentPngBlob(
        blockLayout.pages[0],
        writerSettings,
        4
      );
      await shareOrDownloadPng(blob, `handwriting-block-${idx + 1}.png`);
      const kb = (blob.size / 1024).toFixed(1);
      setStickerStatus(`บันทึกบล็อกที่ ${idx + 1} (PNG โปร่งใส, ${kb} KB) สำเร็จ`);
    } catch (err) {
      setStickerStatus(
        `บันทึก PNG บล็อกที่ ${idx + 1} ไม่สำเร็จ: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsExportingSticker(false);
    }
  };

  const loadPdfBytesIntoOverlay = async (bytes: Uint8Array, name: string) => {
    setIsLoadingPdf(true);
    setOverlayError('');
    setOverlayStatus('');
    try {
      if (pdfDestroyRef.current) {
        await pdfDestroyRef.current();
        pdfDestroyRef.current = null;
      }
      const loaded = await loadPdfDocument(bytes);
      pdfDestroyRef.current = loaded.destroy;
      setPdfBytes(bytes);
      setPdfDoc(loaded.doc);
      setPdfName(name);
      setPdfPageCount(loaded.numPages);
      setOverlayPageIdx(0);
      setOverlayBoxes([]);
      setSelectedBoxId(null);
      setOverlayStatus(`โหลด PDF สำเร็จ: "${name}" (${loaded.numPages} หน้า)`);
    } catch (err) {
      setOverlayError(
        `ไม่สามารถเปิดไฟล์ PDF ได้: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsLoadingPdf(false);
    }
  };

  const handleUploadPdfFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      await loadPdfBytesIntoOverlay(new Uint8Array(buffer), file.name);
    } catch (err) {
      setOverlayError(
        `อ่านไฟล์ไม่สำเร็จ: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleLoadDemoWorksheet = async () => {
    setIsLoadingPdf(true);
    setOverlayError('');
    try {
      const demoBytes = await generateSampleWorksheetPdf();
      await loadPdfBytesIntoOverlay(demoBytes, 'sample-worksheet-2p.pdf');
    } catch (err) {
      setOverlayError(
        `สร้างใบงานตัวอย่างไม่สำเร็จ: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
      setIsLoadingPdf(false);
    }
  };

  const handleAddOverlayBox = () => {
    if (!pdfDoc) return;
    const id = `box-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const countOnPage = boxesOnCurrentPage.length;
    const offsetPt = (countOnPage % 5) * 18;
    const widthPt = Math.min(overlayPageSizePt.widthPt - 110, 440);
    const heightPt = 110;
    const xPt = Math.min(overlayPageSizePt.widthPt - widthPt, 58 + offsetPt * 0.5);
    const yPt = Math.min(overlayPageSizePt.heightPt - heightPt, 140 + offsetPt);

    const nextBox: OverlayBox = {
      id,
      pageIndex: overlayPageIdx,
      xPt: Number(xPt.toFixed(1)),
      yPt: Number(yPt.toFixed(1)),
      widthPt: Number(widthPt.toFixed(1)),
      heightPt,
      text: '',
      fontSize: 16,
      lineHeight: 28,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
      penPreset: writerSettings.penPreset ?? 'ballpen',
    };

    setOverlayBoxes((prev) => [...prev, nextBox]);
    setSelectedBoxId(id);
    setOverlayStatus(`เพิ่มกล่องลายมือที่ ${countOnPage + 1} ในหน้า ${overlayPageIdx + 1} แล้ว`);
  };

  const handleUpdateBox = (boxId: string, patch: Partial<OverlayBox>) => {
    setOverlayBoxes((prev) =>
      prev.map((box) => (box.id === boxId ? { ...box, ...patch } : box))
    );
  };

  const handleDuplicateSelectedBox = () => {
    if (!selectedBox) return;
    const id = `box-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const dup: OverlayBox = {
      ...selectedBox,
      id,
      xPt: Math.min(overlayPageSizePt.widthPt - selectedBox.widthPt, selectedBox.xPt + 16),
      yPt: Math.min(overlayPageSizePt.heightPt - selectedBox.heightPt, selectedBox.yPt + 20),
    };
    setOverlayBoxes((prev) => [...prev, dup]);
    setSelectedBoxId(id);
  };

  const handleDeleteSelectedBox = () => {
    if (!selectedBox) return;
    setOverlayBoxes((prev) => prev.filter((b) => b.id !== selectedBox.id));
    setSelectedBoxId(null);
  };

  const handleExportOverlayPdf = async () => {
    if (!pdfBytes || !pdfDoc) return;
    setIsExportingOverlay(true);
    setOverlayError('');
    setOverlayStatus('');
    try {
      const outBytes = await exportOverlayToVectorPdf(
        pdfBytes,
        overlayBoxes,
        profile,
        humanizerSettings
      );
      const baseName = pdfName.replace(/\.pdf$/i, '') || 'worksheet';
      const outcome = await shareOrDownloadPdf(outBytes, `${baseName}-handwritten.pdf`);
      const kb = (outBytes.byteLength / 1024).toFixed(1);
      setOverlayStatus(
        outcome === 'shared'
          ? `แชร์ Overlay Vector PDF สำเร็จ (${pdfPageCount} หน้า, ${kb} KB)`
          : `ส่งออก Overlay Vector PDF สำเร็จ (${pdfPageCount} หน้า, ${kb} KB)`
      );
    } catch (err) {
      setOverlayError(
        `ส่งออก Overlay PDF ไม่สำเร็จ: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsExportingOverlay(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Writer Mode Switcher + Active Profile Pill */}
      <div className="flex flex-col gap-2 rounded-2xl border border-[#E2DCD0] bg-white p-3 shadow-sm lg:flex-row lg:items-center lg:justify-between">
        <div
          role="tablist"
          aria-label="โหมดการเขียน Writer Mode"
          className="tablist-scroll w-fit max-w-full gap-1 rounded-xl border border-[#E2DCD0] bg-[#F1EDE4] p-1"
        >
          <button
            type="button"
            role="tab"
            data-testid="writer-mode-paper"
            aria-selected={writerMode === 'paper'}
            onClick={() => setWriterMode('paper')}
            className={`touch-control inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:text-sm ${
              writerMode === 'paper'
                ? 'bg-white text-[#1A3C8B] shadow-xs'
                : 'text-[#5C6472] hover:text-[#1F2430]'
            }`}
          >
            <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>กระดาษสมุด (GoodNotes Paper)</span>
          </button>

          <button
            type="button"
            role="tab"
            data-testid="writer-mode-overlay"
            aria-selected={writerMode === 'pdf-overlay'}
            onClick={() => setWriterMode('pdf-overlay')}
            className={`touch-control inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:text-sm ${
              writerMode === 'pdf-overlay'
                ? 'bg-white text-[#1A3C8B] shadow-xs'
                : 'text-[#5C6472] hover:text-[#1F2430]'
            }`}
          >
            <FilePlus2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>ใบงาน PDF (PDF Overlay)</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold ${
              activeSource === 'demo'
                ? 'border border-amber-300 bg-amber-50 text-amber-900'
                : 'border border-[#D8D0C0] bg-[#FAF8F3] text-[#1A3C8B]'
            }`}
          >
            {activeSource === 'demo' && <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>
              {activeSource === 'demo' ? 'กำลังใช้: ตัวอย่าง Demo' : 'กำลังใช้: ลายมือของฉัน'}
            </span>
          </span>
          {activeSource === 'demo' && onSwitchSource && (
            <button
              type="button"
              onClick={() => onSwitchSource('mine')}
              className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-semibold text-amber-900 hover:bg-amber-50"
            >
              สลับกลับ
            </button>
          )}
        </div>
      </div>

      {/* Mode 1: GoodNotes Paper (Phase 1 — intact) */}
      {writerMode === 'paper' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Text & Settings Panel */}
          <section className="min-w-0 space-y-4 lg:col-span-5">
            <div className="rounded-2xl border border-[#E2DCD0] bg-white p-4 shadow-sm">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="writer-textarea" className="text-sm font-bold text-[#1F2430]">
                  ข้อความที่ต้องการเขียน (Text Input)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="toggle-ocr-panel-btn"
                    aria-expanded={showOcrPanel}
                    onClick={() => setShowOcrPanel((prev) => !prev)}
                    className={`touch-control inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      showOcrPanel
                        ? 'border-[#1A3C8B] bg-[#1A3C8B] text-white hover:bg-[#153173]'
                        : 'border-[#1A3C8B]/30 bg-[#F4F7FC] text-[#1A3C8B] hover:bg-[#E8EEF9]'
                    }`}
                  >
                    <ScanText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>สแกนรูปเป็นลายมือ (OCR)</span>
                  </button>
                  <button
                    type="button"
                    data-testid="insert-sample-text-btn"
                    onClick={handleInsertSample}
                    className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#1A3C8B]/30 bg-[#E8EEF9] px-3 py-1.5 text-xs font-semibold text-[#1A3C8B] transition hover:bg-[#DCE6F7]"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>ใส่ข้อความตัวอย่างภาษาไทย</span>
                  </button>
                  <button
                    type="button"
                    data-testid="clear-text-btn"
                    disabled={text.trim().length === 0}
                    onClick={() => setShowClearConfirm(true)}
                    className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>ล้างข้อความ</span>
                  </button>
                </div>
              </div>

              {showOcrPanel && (
                <ImageToTextPanel
                  onReplaceText={handleOcrReplaceText}
                  onAppendText={handleOcrAppendText}
                  onClose={() => setShowOcrPanel(false)}
                />
              )}

              <textarea
                ref={textareaRef}
                id="writer-textarea"
                data-testid="writer-textarea"
                rows={7}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setQuickEditLine(null);
                  setCurrentPageIdx(0);
                }}
                placeholder="วางข้อความภาษาไทยหรือภาษาอังกฤษยาวๆ ที่นี่..."
                className="w-full rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] p-3 text-sm leading-relaxed text-[#1F2430] outline-none transition focus:border-[#1A3C8B] focus:ring-2 focus:ring-[#1A3C8B]/15"
              />

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#5C6472]">
                <span>ความยาว: {Array.from(text).length} ตัวอักษร</span>
                <span>
                  รวม {layout.pageCount} หน้า A4{' '}
                  {writerSettings.pageOrientation === 'landscape' ? 'แนวนอน' : 'แนวตั้ง'} ·{' '}
                  {layout.totalGlyphs} glyphs
                </span>
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-[#5C6472]">
                เคล็ดลับ: ขึ้นต้นบรรทัดด้วย <code className="rounded bg-[#F1EDE4] px-1 font-semibold text-[#C60708]"># หัวข้อ</code> เพื่อสร้างหัวข้อตัวใหญ่ขีดเส้นแดง · ใส่ <code className="rounded bg-[#F1EDE4] px-1 font-semibold text-[#05458D]">---</code> บรรทัดเดี่ยวเพื่อขึ้นหน้าใหม่ (เว้นบรรทัดว่างเพื่อแยกบล็อกสติกเกอร์)
              </p>

              {layout.missingChars.length > 0 && (
                <div
                  data-testid="missing-chars-badge"
                  className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900"
                >
                  <div className="mb-1.5 flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                    <span>
                      พบตัวอักษรที่ยังไม่ได้ฝึกเขียน ({layout.missingChars.length} ตัว) — แสดงด้วยเส้นสำรองชั่วคราว
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {layout.missingChars.slice(0, 24).map((ch) => {
                      const packId = findPackIdForChar(ch);
                      return packId ? (
                        <button
                          key={ch}
                          type="button"
                          onClick={() => onJumpToTrainChar(packId, ch)}
                          className="rounded-lg border border-amber-300 bg-white px-2 py-0.5 font-semibold text-amber-900 hover:bg-amber-100"
                          title={`คลิกเพื่อไปฝึกเขียน "${ch}"`}
                        >
                          {ch}
                        </button>
                      ) : (
                        <span
                          key={ch}
                          className="rounded-lg border border-amber-200 bg-white/70 px-2 py-0.5 font-medium"
                        >
                          {ch}
                        </span>
                      );
                    })}
                    {layout.missingChars.length > 24 && (
                      <span className="self-center text-amber-700">
                        +{layout.missingChars.length - 24} ตัว
                      </span>
                    )}
                  </div>
                </div>
              )}

              {layout.skippedUnsupportedChars && layout.skippedUnsupportedChars.length > 0 && (
                <div
                  data-testid="skipped-chars-notice"
                  role="status"
                  className="mt-2 rounded-xl border border-amber-300 bg-amber-50/90 p-2.5 text-xs text-amber-900"
                >
                  <div className="mb-1 flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                    <span>
                      ข้ามสัญลักษณ์ที่ไม่รองรับ ({layout.skippedUnsupportedChars.length} ตัว) เพื่อไม่ให้แสดงกล่อง ▯ บนกระดาษ
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {layout.skippedUnsupportedChars.slice(0, 24).map((ch) => (
                      <span
                        key={ch}
                        className="rounded-lg border border-amber-300 bg-white px-2 py-0.5 font-medium"
                      >
                        {ch}
                      </span>
                    ))}
                    {layout.skippedUnsupportedChars.length > 24 && (
                      <span className="self-center text-amber-700">
                        +{layout.skippedUnsupportedChars.length - 24} ตัว
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Paper & Pen Settings */}
            <div className="space-y-3.5 rounded-2xl border border-[#E2DCD0] bg-white p-3.5 shadow-sm sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#1F2430]">
                  กระดาษและปากกา (Paper & Pen)
                </h3>
                <div
                  role="radiogroup"
                  aria-label="แนวหน้ากระดาษ Page Orientation"
                  className="inline-flex shrink-0 items-center rounded-xl border border-[#E2DCD0] bg-[#F1EDE4] p-0.5"
                >
                  {(
                    [
                      { id: 'portrait', label: 'แนวตั้ง' },
                      { id: 'landscape', label: 'แนวนอน' },
                    ] as const
                  ).map((opt) => {
                    const active = (writerSettings.pageOrientation ?? 'portrait') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        data-testid={`orientation-${opt.id}`}
                        aria-checked={active}
                        onClick={() => {
                          setWriterSettings((prev) => ({ ...prev, pageOrientation: opt.id }));
                          setCurrentPageIdx(0);
                        }}
                        className={`touch-control whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                          active
                            ? 'bg-white text-[#1A3C8B] shadow-xs'
                            : 'text-[#5C6472] hover:text-[#1F2430]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
                {PAPER_OPTIONS.map((opt) => {
                  const active = writerSettings.paperTemplate === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`paper-template-${opt.id}`}
                      onClick={() =>
                        setWriterSettings((prev) => ({ ...prev, paperTemplate: opt.id }))
                      }
                      className={`touch-control min-w-0 rounded-xl border px-2.5 py-2 text-left text-xs font-semibold transition ${
                        active
                          ? 'border-[#1A3C8B] bg-[#E8EEF9] text-[#1A3C8B]'
                          : 'border-[#E2DCD0] bg-[#FAF8F3] text-[#1F2430] hover:bg-[#F1EDE4]'
                      }`}
                    >
                      <div className="leading-snug">{opt.labelTh}</div>
                      <div className="text-[11px] font-normal leading-snug text-[#5C6472]">
                        {opt.labelEn}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#1F2430]">สีหมึก (Ink Color)</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {INK_PRESETS.map((preset) => {
                    const active = writerSettings.inkColor === preset.color;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          setWriterSettings((prev) => ({ ...prev, inkColor: preset.color }))
                        }
                        aria-label={`Ink ${preset.labelEn}`}
                        className={`touch-control inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                          active
                            ? 'border-[#1A3C8B] bg-[#E8EEF9] text-[#1A3C8B]'
                            : 'border-[#D8D0C0] bg-white text-[#1F2430]'
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 shrink-0 rounded-full border border-black/15"
                          style={{ backgroundColor: preset.color }}
                        />
                        <span>{preset.labelTh}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-[#1F2430]">
                  หัวปากกา (Pen Preset)
                </span>
                <div
                  role="radiogroup"
                  aria-label="หัวปากกา Pen Preset"
                  className="grid grid-cols-3 gap-1.5"
                >
                  {PEN_PRESETS.map((preset) => {
                    const active = (writerSettings.penPreset ?? 'ballpen') === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        data-testid={`pen-preset-${preset.id}`}
                        aria-checked={active}
                        onClick={() =>
                          setWriterSettings((prev) => ({ ...prev, penPreset: preset.id }))
                        }
                        className={`touch-control min-w-0 rounded-xl border px-1.5 py-2 text-center transition ${
                          active
                            ? 'border-[#1A3C8B] bg-[#E8EEF9] font-semibold text-[#1A3C8B]'
                            : 'border-[#E2DCD0] bg-[#FAF8F3] font-medium text-[#1F2430] hover:bg-[#F1EDE4]'
                        }`}
                      >
                        <div className="whitespace-nowrap text-[11px] font-semibold leading-tight sm:text-xs">
                          {preset.labelEn}
                        </div>
                        <div className="mt-0.5 text-[10px] leading-tight text-[#5C6472]">
                          {preset.labelTh}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <div className="flex justify-between gap-2 font-medium">
                    <span>ขนาดปากกา</span>
                    <span className="shrink-0 text-[#1A3C8B]">{writerSettings.penWidth.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0.6}
                    max={2.4}
                    step={0.05}
                    value={writerSettings.penWidth}
                    onChange={(e) =>
                      setWriterSettings((prev) => ({ ...prev, penWidth: Number(e.target.value) }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <div className="flex justify-between gap-2 font-medium">
                    <span>ขนาดตัวอักษร</span>
                    <span className="shrink-0 text-[#1A3C8B]">{writerSettings.fontSize} pt</span>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={28}
                    step={1}
                    value={writerSettings.fontSize}
                    onChange={(e) =>
                      setWriterSettings((prev) => ({ ...prev, fontSize: Number(e.target.value) }))
                    }
                    className="w-full"
                  />
                </label>

                <div className="space-y-1.5 text-xs">
                  <label className="block space-y-1">
                    <div className="flex justify-between gap-2 font-medium">
                      <span>ระยะบรรทัด</span>
                      <span className="shrink-0 text-[#1A3C8B]">{writerSettings.lineHeight} pt</span>
                    </div>
                    <input
                      type="range"
                      data-testid="slider-line-height"
                      min={16}
                      max={42}
                      step={0.5}
                      value={writerSettings.lineHeight}
                      onChange={(e) =>
                        setWriterSettings((prev) => ({ ...prev, lineHeight: Number(e.target.value) }))
                      }
                      className="w-full"
                    />
                  </label>
                  <div className="flex flex-wrap gap-1" role="group" aria-label="GoodNotes Line-Spacing Presets">
                    {[
                      { pt: 17.5, label: '17.5 แคบ' },
                      { pt: 23, label: '23 GN' },
                      { pt: 25, label: '25 กว้าง' },
                      { pt: 28, label: '28' },
                      { pt: 32, label: '32' },
                    ].map((preset) => {
                      const active = writerSettings.lineHeight === preset.pt;
                      return (
                        <button
                          key={preset.pt}
                          type="button"
                          data-testid={`line-spacing-preset-${preset.pt}`}
                          aria-pressed={active}
                          onClick={() =>
                            setWriterSettings((prev) => ({ ...prev, lineHeight: preset.pt }))
                          }
                          className={`whitespace-nowrap rounded-lg border px-2 py-1 text-[10px] font-semibold leading-none transition ${
                            active
                              ? 'border-[#1A3C8B] bg-[#1A3C8B] text-white'
                              : 'border-[#D8D0C0] bg-[#FAF8F3] text-[#374151] hover:bg-[#F1EDE4]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="block space-y-1 text-xs">
                  <div className="flex justify-between gap-2 font-medium">
                    <span>ช่องไฟตัวอักษร</span>
                    <span className="shrink-0 text-[#1A3C8B]">
                      {(writerSettings.letterSpacing ?? 10) >= 0 ? '+' : ''}
                      {writerSettings.letterSpacing ?? 10}%
                    </span>
                  </div>
                  <input
                    type="range"
                    data-testid="slider-letter-spacing"
                    min={-10}
                    max={40}
                    step={1}
                    value={writerSettings.letterSpacing ?? 10}
                    onChange={(e) =>
                      setWriterSettings((prev) => ({
                        ...prev,
                        letterSpacing: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1 text-xs sm:col-span-2">
                  <div className="flex justify-between gap-2 font-medium">
                    <span>ความสูงวรรณยุกต์ (Tone Height)</span>
                    <span className="shrink-0 text-[#1A3C8B]">
                      {(writerSettings.toneHeightOffset ?? 0) > 0 ? '+' : ''}
                      {writerSettings.toneHeightOffset ?? 0}%
                    </span>
                  </div>
                  <input
                    type="range"
                    data-testid="slider-tone-height-offset"
                    min={-30}
                    max={30}
                    step={1}
                    value={writerSettings.toneHeightOffset ?? 0}
                    onChange={(e) =>
                      setWriterSettings((prev) => ({
                        ...prev,
                        toneHeightOffset: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              </div>

              <label className="touch-control flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#E2DCD0] bg-[#FAF8F3] px-3 py-2 text-xs font-semibold text-[#1F2430]">
                <span>ชิดเส้นบรรทัดอัตโนมัติ (Snap to Paper Lines)</span>
                <input
                  type="checkbox"
                  checked={writerSettings.snapToLines}
                  onChange={(e) =>
                    setWriterSettings((prev) => ({ ...prev, snapToLines: e.target.checked }))
                  }
                  className="h-4 w-4 shrink-0 accent-[#1A3C8B]"
                />
              </label>
            </div>

            {/* Humanizer v3 Controls */}
            <div className="space-y-3 rounded-2xl border border-[#E2DCD0] bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#1F2430]">
                    ความธรรมชาติลายมือ (Humanizer v3)
                  </h3>
                  <p className="text-[11px] text-[#5C6472]">Seed: #{humanizerSettings.seed}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="toggle-straight-lines-btn"
                    aria-pressed={
                      humanizerSettings.baselineDrift === 0 &&
                      (humanizerSettings.marginDrift ?? 0) === 0
                    }
                    onClick={() =>
                      setHumanizerSettings((prev) => {
                        const isStraight =
                          prev.baselineDrift === 0 && (prev.marginDrift ?? 0) === 0;
                        return {
                          ...prev,
                          baselineDrift: isStraight ? DEFAULT_HUMANIZER_SETTINGS.baselineDrift : 0,
                          marginDrift: isStraight ? DEFAULT_HUMANIZER_SETTINGS.marginDrift : 0,
                        };
                      })
                    }
                    className={`touch-control inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      humanizerSettings.baselineDrift === 0 &&
                      (humanizerSettings.marginDrift ?? 0) === 0
                        ? 'border-[#1A3C8B] bg-[#1A3C8B] text-white shadow-sm'
                        : 'border-[#1A3C8B]/30 bg-[#F4F7FC] text-[#1A3C8B] hover:bg-[#E8EEF9]'
                    }`}
                  >
                    <span>ตรงบรรทัดเป๊ะ</span>
                  </button>
                  <button
                    type="button"
                    data-testid="toggle-natural-wrap-btn"
                    aria-pressed={writerSettings.naturalWrap !== false}
                    onClick={() =>
                      setWriterSettings((prev) => ({
                        ...prev,
                        naturalWrap: prev.naturalWrap === false ? true : false,
                      }))
                    }
                    className={`touch-control inline-flex items-center gap-1 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      writerSettings.naturalWrap !== false
                        ? 'border-[#1A3C8B] bg-[#1A3C8B] text-white shadow-sm'
                        : 'border-[#1A3C8B]/30 bg-[#F4F7FC] text-[#1A3C8B] hover:bg-[#E8EEF9]'
                    }`}
                  >
                    <span>ตัดขอบขวาธรรมชาติ</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleRerandomize}
                    className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-3 py-1.5 text-xs font-semibold text-[#1F2430] transition hover:bg-[#F1EDE4]"
                  >
                    <Shuffle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>สุ่มใหม่ (Re-randomize)</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <div className="flex justify-between font-medium">
                    <span>สุ่มขนาด (Size Jitter)</span>
                    <span className="text-[#1A3C8B]">{humanizerSettings.sizeJitter}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={0.5}
                    value={humanizerSettings.sizeJitter}
                    onChange={(e) =>
                      setHumanizerSettings((prev) => ({
                        ...prev,
                        sizeJitter: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <div className="flex justify-between font-medium">
                    <span>สุ่มความเอียง (Tilt Jitter)</span>
                    <span className="text-[#1A3C8B]">{humanizerSettings.tiltJitter}°</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={5}
                    step={0.25}
                    value={humanizerSettings.tiltJitter}
                    onChange={(e) =>
                      setHumanizerSettings((prev) => ({
                        ...prev,
                        tiltJitter: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <div className="flex justify-between font-medium">
                    <span>สุ่มช่องไฟ (Spacing Jitter)</span>
                    <span className="text-[#1A3C8B]">{humanizerSettings.spacingJitter}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={12}
                    step={0.5}
                    value={humanizerSettings.spacingJitter}
                    onChange={(e) =>
                      setHumanizerSettings((prev) => ({
                        ...prev,
                        spacingJitter: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <div className="flex justify-between font-medium">
                    <span>คลื่นบรรทัด (Baseline Drift)</span>
                    <span className="text-[#1A3C8B]">{humanizerSettings.baselineDrift}%</span>
                  </div>
                    <input
                      type="range"
                      data-testid="slider-baseline-drift"
                      min={0}
                      max={100}
                      step={1}
                      value={humanizerSettings.baselineDrift}
                    onChange={(e) =>
                      setHumanizerSettings((prev) => ({
                        ...prev,
                        baselineDrift: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              </div>

              <div className="space-y-3 border-t border-[#ECE7DC] pt-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#5C6472]">
                  Stylus Realism (Humanizer v3)
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between gap-2 font-medium">
                      <span className="truncate">ปรับรูปเส้น (Micro-Morph)</span>
                      <span className="shrink-0 text-[#1A3C8B]">
                        {humanizerSettings.microMorph ?? 55}%
                      </span>
                    </div>
                    <input
                      type="range"
                      data-testid="slider-micro-morph"
                      min={0}
                      max={100}
                      step={5}
                      value={humanizerSettings.microMorph ?? 55}
                      onChange={(e) =>
                        setHumanizerSettings((prev) => ({
                          ...prev,
                          microMorph: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between gap-2 font-medium">
                      <span className="truncate">แรงเฉื่อยเอียง (Slant Momentum)</span>
                      <span className="shrink-0 text-[#1A3C8B]">
                        {humanizerSettings.slantMomentum ?? 55}%
                      </span>
                    </div>
                    <input
                      type="range"
                      data-testid="slider-slant-momentum"
                      min={0}
                      max={100}
                      step={5}
                      value={humanizerSettings.slantMomentum ?? 55}
                      onChange={(e) =>
                        setHumanizerSettings((prev) => ({
                          ...prev,
                          slantMomentum: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>

                  <label className="block space-y-1 text-xs sm:col-span-2">
                    <div className="flex justify-between gap-2 font-medium">
                      <span className="truncate">ขอบซ้าย/เอียงบรรทัด (Margin Drift)</span>
                      <span className="shrink-0 text-[#1A3C8B]">
                        {humanizerSettings.marginDrift ?? 8}%
                      </span>
                    </div>
                    <input
                      type="range"
                      data-testid="slider-margin-drift"
                      min={0}
                      max={100}
                      step={1}
                      value={humanizerSettings.marginDrift ?? 8}
                      onChange={(e) =>
                        setHumanizerSettings((prev) => ({
                          ...prev,
                          marginDrift: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>
                </div>

                <label className="touch-control flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#E2DCD0] bg-[#FAF8F3] px-3 py-2 text-xs font-semibold text-[#1F2430]">
                  <span>ชดเชยช่องไฟอัจฉริยะ (Optical Kerning)</span>
                  <input
                    type="checkbox"
                    data-testid="toggle-optical-kerning"
                    checked={humanizerSettings.opticalKerning ?? true}
                    onChange={(e) =>
                      setHumanizerSettings((prev) => ({
                        ...prev,
                        opticalKerning: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 shrink-0 accent-[#1A3C8B]"
                  />
                </label>
              </div>
            </div>
          </section>

          {/* Right: Multi-Page A4 Preview & PDF Export */}
          <section className="min-w-0 space-y-3 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#E2DCD0] bg-white p-3 shadow-sm">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="prev-page-btn"
                  onClick={() => setCurrentPageIdx((prev) => Math.max(0, prev - 1))}
                  disabled={safePageIdx === 0}
                  aria-label="Previous page"
                  className="touch-control inline-flex items-center justify-center rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-2.5 py-1.5 text-[#1F2430] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>

                <span
                  data-testid="page-indicator"
                  data-page-count={layout.pageCount}
                  data-current-page={safePageIdx + 1}
                  className="min-w-[82px] whitespace-nowrap text-center text-sm font-bold text-[#1F2430]"
                >
                  หน้า {safePageIdx + 1} / {layout.pageCount}
                </span>

                <button
                  type="button"
                  data-testid="next-page-btn"
                  onClick={() =>
                    setCurrentPageIdx((prev) => Math.min(layout.pageCount - 1, prev + 1))
                  }
                  disabled={safePageIdx >= layout.pageCount - 1}
                  aria-label="Next page"
                  className="touch-control inline-flex items-center justify-center rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-2.5 py-1.5 text-[#1F2430] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>

                {layout.pageCount > 1 && (
                  <div className="flex flex-wrap items-center gap-1 pl-0.5">
                    {layout.pages.map((p) => (
                      <button
                        key={p.pageIndex}
                        type="button"
                        onClick={() => setCurrentPageIdx(p.pageIndex)}
                        className={`h-7 min-w-7 rounded-lg px-2 text-xs font-semibold transition ${
                          p.pageIndex === safePageIdx
                            ? 'bg-[#1A3C8B] text-white'
                            : 'bg-[#F1EDE4] text-[#5C6472] hover:bg-[#E5DFD2]'
                        }`}
                      >
                        {p.pageNumber}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                data-testid="export-pdf-btn"
                disabled={isExporting}
                onClick={handleExportPdf}
                className="touch-control inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#1A3C8B] px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#153173] active:scale-[0.98] disabled:opacity-60 sm:text-sm"
              >
                <FileDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{isExporting ? 'กำลังสร้าง PDF...' : 'ส่งออก Vector PDF'}</span>
              </button>
            </div>

            {exportStatus && (
              <div
                role="status"
                data-testid="export-status"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-900"
              >
                {exportStatus}
              </div>
            )}

            {quickEditLine && (
              <div
                data-testid="quick-line-editor"
                className="space-y-2 rounded-2xl border border-[#1A3C8B]/30 bg-[#F4F7FC] p-3 shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="quick-line-editor-input"
                    className="text-xs font-bold text-[#1A3C8B]"
                  >
                    แก้ไขบรรทัดที่ {quickEditLine.lineIndex + 1} (แตะเพื่อแก้ด่วน)
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="quick-line-break-btn"
                      onClick={handleQuickEditBreakLine}
                      className="touch-control inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#1A3C8B]/30 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1A3C8B] transition hover:bg-[#E8EEF9]"
                    >
                      <CornerDownLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>ตัดบรรทัดตรงนี้ (↵)</span>
                    </button>
                    <button
                      type="button"
                      data-testid="quick-line-close-btn"
                      onClick={() => setQuickEditLine(null)}
                      aria-label="ปิดตัวแก้ไขบรรทัดด่วน"
                      className="touch-control inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#D8D0C0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#374151] transition hover:bg-[#F1EDE4]"
                    >
                      <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>ปิด</span>
                    </button>
                  </div>
                </div>
                <input
                  ref={quickEditorRef}
                  id="quick-line-editor-input"
                  data-testid="quick-line-editor-input"
                  type="text"
                  value={quickEditLine.text}
                  onChange={(e) => handleQuickEditChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleQuickEditBreakLine();
                    } else if (e.key === 'Escape') {
                      setQuickEditLine(null);
                    }
                  }}
                  placeholder="แก้ไขข้อความบรรทัดนี้..."
                  className="w-full rounded-xl border border-[#1A3C8B]/35 bg-white px-3 py-2 text-sm text-[#1F2430] outline-none transition focus:border-[#1A3C8B] focus:ring-2 focus:ring-[#1A3C8B]/15"
                />
              </div>
            )}

            <div className="rounded-2xl border border-[#E2DCD0] bg-[#EAE5DA] p-3 shadow-inner sm:p-4">
              <PagePreviewCanvas
                page={activePage}
                writerSettings={writerSettings}
                onTapPosition={handleTapPreviewPosition}
              />
            </div>

            {/* GoodNotes Transparent PNG Sticker / Block Bar */}
            <div
              data-testid="goodnotes-sticker-panel"
              className="space-y-3 rounded-2xl border border-[#E2DCD0] bg-white p-3.5 shadow-sm sm:p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-[#1F2430]">
                    สติกเกอร์สำหรับ GoodNotes (PNG โปร่งใส)
                  </h3>
                  <p className="text-[11px] leading-snug text-[#5C6472]">
                    ส่งออกเฉพาะหมึกลายมือพื้นหลังโปร่งใส (4x Ultra-Sharp, ตัดขอบพอดีหมึก) เพื่อวาง ย่อขยาย และลบได้อิสระใน GoodNotes
                  </p>
                  <p className="mt-1 text-[11px] leading-snug text-[#1A3C8B]/85">
                    เคล็ดลับ: ลากย่อขยายสติกเกอร์ให้ตรงกับเส้นบรรทัดใน GoodNotes ได้เนียนๆ (แนะนำกดปุ่ม <strong>ตรงบรรทัดเป๊ะ</strong> ด้านซ้ายหากวางทับกระดาษมีเส้น)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="copy-page-png-btn"
                  disabled={isExportingSticker || !activePage}
                  onClick={() => void handleCopyPagePng()}
                  className="touch-control inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1A3C8B] px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#153173] disabled:opacity-50"
                >
                  <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>คัดลอกหน้านี้ (PNG โปร่งใส)</span>
                </button>

                <button
                  type="button"
                  data-testid="download-page-png-btn"
                  disabled={isExportingSticker || !activePage}
                  onClick={() => void handleDownloadPagePng()}
                  className="touch-control inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#1A3C8B]/30 bg-[#F4F7FC] px-3 py-2 text-xs font-semibold text-[#1A3C8B] transition hover:bg-[#E8EEF9] disabled:opacity-50"
                >
                  <ImageDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>บันทึกหน้านี้ (PNG โปร่งใส)</span>
                </button>
              </div>

              {stickerStatus && (
                <div
                  role="status"
                  data-testid="sticker-export-status"
                  className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold leading-snug text-emerald-900"
                >
                  {stickerStatus}
                </div>
              )}

              <div className="space-y-2 border-t border-[#ECE7DC] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1F2430]">
                    แยกเป็นบล็อก (ตามย่อหน้า)
                  </span>
                  <span className="text-[11px] font-medium text-[#5C6472]">
                    {textBlocks.length} บล็อก
                  </span>
                </div>

                {textBlocks.length > 0 ? (
                  <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
                    {textBlocks.map((blockText, idx) => {
                      const previewLine = blockText.split('\n')[0].trim();
                      return (
                        <div
                          key={`${idx}-${previewLine.slice(0, 12)}`}
                          data-testid={`sticker-block-item-${idx}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2DCD0] bg-[#FAF8F3] px-3 py-2"
                        >
                          <div className="min-w-0 flex-1 basis-[180px]">
                            <div className="text-[11px] font-bold text-[#1A3C8B]">
                              บล็อก {idx + 1}
                            </div>
                            <div className="truncate text-xs text-[#374151]">
                              {previewLine}
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`copy-block-png-btn-${idx}`}
                              disabled={isExportingSticker}
                              onClick={() => void handleCopyBlockPng(blockText, idx)}
                              className="touch-control inline-flex items-center gap-1 rounded-lg border border-[#1A3C8B]/25 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#1A3C8B] transition hover:bg-[#E8EEF9] disabled:opacity-50"
                            >
                              <Copy className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>คัดลอก PNG</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`download-block-png-btn-${idx}`}
                              disabled={isExportingSticker}
                              onClick={() => void handleDownloadBlockPng(blockText, idx)}
                              className="touch-control inline-flex items-center gap-1 rounded-lg border border-[#D8D0C0] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#1F2430] transition hover:bg-[#F1EDE4] disabled:opacity-50"
                            >
                              <ImageDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>บันทึก PNG</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="rounded-xl border border-dashed border-[#D8D0C0] bg-[#FAF8F3] px-3 py-2.5 text-center text-xs text-[#5C6472]">
                    พิมพ์ข้อความและเว้นบรรทัดว่างเพื่อแยกเป็นบล็อกสติกเกอร์สำหรับ GoodNotes
                  </p>
                )}
              </div>
            </div>
          </section>
        </div>
      ) : (
        /* Mode 2: PDF Overlay Mode (Phase 2) */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: PDF Loader & Selected Box Inspector */}
          <section className="min-w-0 space-y-4 lg:col-span-5">
            <div className="space-y-3 rounded-2xl border border-[#E2DCD0] bg-white p-4 shadow-sm">
              <div>
                <h2 className="text-sm font-bold text-[#1F2430]">
                  จัดการใบงาน PDF (Worksheet Loader)
                </h2>
                <p className="text-xs text-[#5C6472]">
                  อัปโหลดใบงาน PDF จากอาจารย์หรือ GoodNotes แล้ววางกล่องลายมือลงบนหน้าได้ทันที
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="upload-pdf-btn"
                  disabled={isLoadingPdf}
                  onClick={() => pdfFileInputRef.current?.click()}
                  className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-3.5 py-2 text-xs font-semibold text-[#1F2430] transition hover:bg-[#F1EDE4] disabled:opacity-50"
                >
                  <FileUp className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>อัปโหลดไฟล์ .pdf</span>
                </button>
                <input
                  ref={pdfFileInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={handleUploadPdfFile}
                />

                <button
                  type="button"
                  data-testid="load-demo-pdf-btn"
                  disabled={isLoadingPdf}
                  onClick={() => void handleLoadDemoWorksheet()}
                  className="touch-control inline-flex items-center gap-1.5 rounded-xl bg-[#1A3C8B] px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#153173] disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{isLoadingPdf ? 'กำลังโหลด...' : 'โหลดใบงานตัวอย่าง (Demo PDF)'}</span>
                </button>
              </div>

              {pdfName && (
                <div className="rounded-xl border border-[#E8E2D5] bg-[#FAF8F3] px-3 py-2 text-xs text-[#4B5563]">
                  <span className="font-semibold text-[#1F2430]">{pdfName}</span> · {pdfPageCount} หน้า ·{' '}
                  {overlayPageSizePt.widthPt.toFixed(0)} × {overlayPageSizePt.heightPt.toFixed(0)} pt
                </div>
              )}

              {overlayError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800"
                >
                  {overlayError}
                </div>
              )}
            </div>

            {/* Selected Box Inspector */}
            <div className="space-y-3 rounded-2xl border border-[#E2DCD0] bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#1F2430]">
                  แก้ไขกล่องลายมือ (Box Inspector)
                </h3>
                <button
                  type="button"
                  data-testid="add-overlay-box-btn"
                  disabled={!pdfDoc}
                  onClick={handleAddOverlayBox}
                  className="touch-control inline-flex items-center gap-1.5 rounded-xl bg-[#166534] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#14532D] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>เพิ่มกล่องลายมือ</span>
                </button>
              </div>

              {boxesOnCurrentPage.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {boxesOnCurrentPage.map((b, i) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setSelectedBoxId(b.id)}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                        b.id === selectedBoxId
                          ? 'border-[#1A3C8B] bg-[#E8EEF9] text-[#1A3C8B]'
                          : 'border-[#E2DCD0] bg-[#FAF8F3] text-[#5C6472] hover:text-[#1F2430]'
                      }`}
                    >
                      กล่อง #{i + 1}
                    </button>
                  ))}
                </div>
              )}

              {selectedBox ? (
                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="overlay-box-text"
                      className="mb-1 block text-xs font-semibold text-[#1F2430]"
                    >
                      ข้อความในกล่อง (Thai / English)
                    </label>
                    <textarea
                      id="overlay-box-text"
                      data-testid="overlay-box-text"
                      rows={4}
                      value={selectedBox.text}
                      onChange={(e) => handleUpdateBox(selectedBox.id, { text: e.target.value })}
                      placeholder="พิมพ์คำตอบภาษาไทยหรืออังกฤษลงบนใบงาน..."
                      className="w-full rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] p-2.5 text-sm leading-relaxed text-[#1F2430] outline-none focus:border-[#1A3C8B] focus:ring-2 focus:ring-[#1A3C8B]/15"
                    />
                    <div className="mt-1 flex flex-wrap justify-between gap-2 text-[11px] text-[#5C6472]">
                      <span>
                        ตำแหน่ง: ({selectedBox.xPt.toFixed(0)}, {selectedBox.yPt.toFixed(0)}) pt · ขนาด{' '}
                        {selectedBox.widthPt.toFixed(0)} × {selectedBox.heightPt.toFixed(0)} pt
                      </span>
                      {selectedBoxLayout && (
                        <span>
                          {selectedBoxLayout.lineCount} บรรทัด
                          {selectedBoxLayout.overflowed ? ' · ข้อความล้นกรอบ' : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  {selectedBoxLayout && selectedBoxLayout.missingChars.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                      <div className="mb-1 flex items-center gap-1 font-semibold">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
                        <span>ยังไม่ได้ฝึก ({selectedBoxLayout.missingChars.length} ตัว)</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {selectedBoxLayout.missingChars.slice(0, 12).map((ch) => {
                          const packId = findPackIdForChar(ch);
                          return packId ? (
                            <button
                              key={ch}
                              type="button"
                              onClick={() => onJumpToTrainChar(packId, ch)}
                              className="rounded border border-amber-300 bg-white px-1.5 py-0.5 font-semibold"
                            >
                              {ch}
                            </button>
                          ) : (
                            <span key={ch} className="rounded bg-white/70 px-1.5 py-0.5">
                              {ch}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#1F2430]">สีหมึก</span>
                    <div className="flex items-center gap-1.5">
                      {INK_PRESETS.map((preset) => {
                        const active = selectedBox.inkColor === preset.color;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() =>
                              handleUpdateBox(selectedBox.id, { inkColor: preset.color })
                            }
                            className={`touch-control inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-semibold transition ${
                              active
                                ? 'border-[#1A3C8B] bg-[#E8EEF9] text-[#1A3C8B]'
                                : 'border-[#D8D0C0] bg-white text-[#1F2430]'
                            }`}
                          >
                            <span
                              className="h-3 w-3 rounded-full border border-black/15"
                              style={{ backgroundColor: preset.color }}
                            />
                            <span>{preset.labelTh}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-[#1F2430]">หัวปากกา</span>
                    <div
                      role="radiogroup"
                      aria-label="หัวปากกากล่อง Overlay"
                      className="grid grid-cols-3 gap-1.5"
                    >
                      {PEN_PRESETS.map((preset) => {
                        const active = (selectedBox.penPreset ?? 'ballpen') === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() =>
                              handleUpdateBox(selectedBox.id, { penPreset: preset.id })
                            }
                            className={`touch-control min-w-0 rounded-lg border px-2 py-1.5 text-center text-[11px] font-semibold transition ${
                              active
                                ? 'border-[#1A3C8B] bg-[#E8EEF9] text-[#1A3C8B]'
                                : 'border-[#D8D0C0] bg-white text-[#1F2430]'
                            }`}
                          >
                            <span className="block truncate">{preset.labelEn}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-medium">
                        <span>ขนาดตัวอักษร</span>
                        <span className="text-[#1A3C8B]">{selectedBox.fontSize} pt</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={28}
                        step={1}
                        value={selectedBox.fontSize}
                        onChange={(e) =>
                          handleUpdateBox(selectedBox.id, { fontSize: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </label>

                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-medium">
                        <span>ระยะบรรทัด</span>
                        <span className="text-[#1A3C8B]">{selectedBox.lineHeight} pt</span>
                      </div>
                      <input
                        type="range"
                        min={16}
                        max={44}
                        step={1}
                        value={selectedBox.lineHeight}
                        onChange={(e) =>
                          handleUpdateBox(selectedBox.id, { lineHeight: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </label>

                    <label className="block space-y-1 text-xs">
                      <div className="flex justify-between font-medium">
                        <span>ขนาดปากกา</span>
                        <span className="text-[#1A3C8B]">{selectedBox.penWidth.toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={0.6}
                        max={2.4}
                        step={0.05}
                        value={selectedBox.penWidth}
                        onChange={(e) =>
                          handleUpdateBox(selectedBox.id, { penWidth: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleDuplicateSelectedBox}
                      className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-3 py-1.5 text-xs font-semibold text-[#1F2430] hover:bg-[#F1EDE4]"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>ทำสำเนา</span>
                    </button>

                    <button
                      type="button"
                      data-testid="delete-overlay-box-btn"
                      onClick={handleDeleteSelectedBox}
                      className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>ลบกล่องนี้</span>
                    </button>
                  </div>
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-[#D8D0C0] bg-[#FAF8F3] p-4 text-center text-xs text-[#5C6472]">
                  {pdfDoc
                    ? 'กด "+ เพิ่มกล่องลายมือ" หรือคลิกเลือกกล่องบนหน้าใบงานเพื่อแก้ไขข้อความ ลากย้าย และปรับขนาด'
                    : 'อัปโหลดไฟล์ PDF หรือกด "โหลดใบงานตัวอย่าง (Demo PDF)" เพื่อเริ่มต้น'}
                </p>
              )}
            </div>
          </section>

          {/* Right: Interactive PDF Page Canvas & Export */}
          <section className="min-w-0 space-y-3 lg:col-span-7">
            <div className="flex flex-col gap-3 rounded-2xl border border-[#E2DCD0] bg-white p-3.5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="overlay-prev-page-btn"
                  disabled={!pdfDoc || overlayPageIdx === 0}
                  onClick={() => {
                    setOverlayPageIdx((p) => Math.max(0, p - 1));
                    setSelectedBoxId(null);
                  }}
                  aria-label="Previous PDF page"
                  className="touch-control inline-flex items-center justify-center rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-2.5 py-1.5 text-[#1F2430] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>

                <span
                  data-testid="overlay-page-indicator"
                  className="min-w-[92px] text-center text-sm font-bold text-[#1F2430]"
                >
                  {pdfDoc ? `หน้า ${overlayPageIdx + 1} / ${pdfPageCount}` : 'ยังไม่มี PDF'}
                </span>

                <button
                  type="button"
                  data-testid="overlay-next-page-btn"
                  disabled={!pdfDoc || overlayPageIdx >= pdfPageCount - 1}
                  onClick={() => {
                    setOverlayPageIdx((p) => Math.min(pdfPageCount - 1, p + 1));
                    setSelectedBoxId(null);
                  }}
                  aria-label="Next PDF page"
                  className="touch-control inline-flex items-center justify-center rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-2.5 py-1.5 text-[#1F2430] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>

                {pdfPageCount > 1 && (
                  <div className="flex flex-wrap items-center gap-1 pl-1">
                    {Array.from({ length: pdfPageCount }).map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setOverlayPageIdx(idx);
                          setSelectedBoxId(null);
                        }}
                        className={`h-7 min-w-7 rounded-lg px-2 text-xs font-semibold transition ${
                          idx === overlayPageIdx
                            ? 'bg-[#1A3C8B] text-white'
                            : 'bg-[#F1EDE4] text-[#5C6472] hover:bg-[#E5DFD2]'
                        }`}
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                data-testid="export-overlay-pdf-btn"
                disabled={!pdfDoc || isExportingOverlay}
                onClick={() => void handleExportOverlayPdf()}
                className="touch-control inline-flex items-center justify-center gap-2 rounded-xl bg-[#1A3C8B] px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[#153173] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FileDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{isExportingOverlay ? 'กำลังส่งออก...' : 'ส่งออก Overlay Vector PDF'}</span>
              </button>
            </div>

            {overlayStatus && (
              <div
                role="status"
                data-testid="overlay-export-status"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-900"
              >
                {overlayStatus}
              </div>
            )}

            <div className="rounded-2xl border border-[#E2DCD0] bg-[#EAE5DA] p-3 shadow-inner sm:p-4">
              {pdfDoc ? (
                <PdfOverlayCanvas
                  pdfDoc={pdfDoc}
                  pageNumber={overlayPageIdx + 1}
                  boxes={overlayBoxes}
                  selectedBoxId={selectedBoxId}
                  profile={profile}
                  humanizerSettings={humanizerSettings}
                  onSelectBox={setSelectedBoxId}
                  onUpdateBox={handleUpdateBox}
                  onPageSizeChange={setOverlayPageSizePt}
                />
              ) : (
                <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-[#CFC7B5] bg-[#FBF8F1] p-6 text-center">
                  <FilePlus2 className="h-10 w-10 text-[#1A3C8B]/60" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-[#1F2430]">
                      ยังไม่ได้โหลดใบงาน PDF
                    </p>
                    <p className="text-xs text-[#5C6472]">
                      อัปโหลดไฟล์ .pdf จากอาจารย์ หรือกดปุ่มด้านล่างเพื่อลองใบงานตัวอย่าง 2 หน้า
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isLoadingPdf}
                    onClick={() => void handleLoadDemoWorksheet()}
                    className="touch-control inline-flex items-center gap-1.5 rounded-xl bg-[#1A3C8B] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#153173]"
                  >
                    <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>โหลดใบงานตัวอย่าง (Demo PDF)</span>
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      <ConfirmDialog
        open={showClearConfirm}
        title="ล้างข้อความทั้งหมดหรือไม่?"
        description={`จะล้างข้อความปัจจุบัน ${text.length} ตัวอักษร — ข้อมูลลายมือที่ฝึกไว้จะไม่ถูกลบ`}
        confirmLabel="ล้างข้อความ"
        cancelLabel="ยกเลิก"
        tone="danger"
        confirmTestId="clear-text-confirm-btn"
        cancelTestId="clear-text-cancel-btn"
        onConfirm={handleConfirmClearText}
        onCancel={() => setShowClearConfirm(false)}
      />
    </div>
  );
};
