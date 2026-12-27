import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Eraser,
  Info,
  PenTool,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  CHARACTER_PACKS,
  CORE_THAI_CHARS,
  MAX_VARIATIONS,
  TARGET_VARIATIONS,
} from '../data/characterPacks';
import {
  denormalizeStrokesToCanvas,
  getSvgPathFromStroke,
  normalizeStrokes,
  renderStrokeOutline,
} from '../engine/strokeUtils';
import { countSavedGlyphs, downloadProfileJson, importProfileJson } from '../storage/profileDb';
import type {
  CharacterPackId,
  GlyphVariation,
  HandwritingProfile,
  ProfileBackupSnapshot,
  ProfileSource,
  StrokePoint,
} from '../types/handwriting';
import { ConfirmDialog } from './ConfirmDialog';
import { DrawingCanvas } from './DrawingCanvas';

interface TrainStudioProps {
  profile: HandwritingProfile;
  myProfile: HandwritingProfile;
  activeSource: ProfileSource;
  backupSnapshot: ProfileBackupSnapshot | null;
  selectedPackId: CharacterPackId;
  selectedChar: string;
  onSelectPack: (packId: CharacterPackId) => void;
  onSelectChar: (char: string) => void;
  onSwitchSource: (source: ProfileSource) => void;
  onSaveProfile: (next: HandwritingProfile) => void;
  onClearPack: (packChars: string[], packLabel: string) => Promise<number>;
  onResetAll: () => Promise<void>;
  onImportProfile: (imported: HandwritingProfile) => Promise<void>;
  onRestoreBackup: () => Promise<void>;
}

type PendingDialog =
  | { type: 'clear-pack' }
  | { type: 'reset-all' }
  | { type: 'import-json'; imported: HandwritingProfile; charCount: number }
  | { type: 'restore-backup' }
  | null;

function formatThaiTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: 'short',
    });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

const SlotThumbnail: React.FC<{ variation?: GlyphVariation }> = ({ variation }) => {
  const paths = useMemo(() => {
    if (!variation || variation.strokes.length === 0) return [];
    const scale = 28;
    const baselineY = 38;
    const widthNorm = Math.max(0.4, variation.bounds.width);
    const startX = (56 - widthNorm * scale) / 2 - variation.bounds.minX * scale;
    const result: string[] = [];
    for (const stroke of variation.strokes) {
      const pts: StrokePoint[] = stroke.map(([x, y, p]) => [
        startX + x * scale,
        baselineY + y * scale,
        p,
      ]);
      const outline = renderStrokeOutline(pts, 2.2);
      const d = getSvgPathFromStroke(outline);
      if (d) result.push(d);
    }
    return result;
  }, [variation]);

  if (paths.length === 0) {
    return (
      <span className="text-[11px] font-medium text-[#9A9589]">ว่าง</span>
    );
  }

  return (
    <svg viewBox="0 0 56 52" className="h-10 w-10" aria-hidden="true">
      <line x1="6" y1="38" x2="50" y2="38" stroke="#E7C5C5" strokeWidth="1" />
      {paths.map((d, idx) => (
        <path key={idx} d={d} fill="#1A3C8B" />
      ))}
    </svg>
  );
};

export const TrainStudio: React.FC<TrainStudioProps> = ({
  profile,
  myProfile,
  activeSource,
  backupSnapshot,
  selectedPackId,
  selectedChar,
  onSelectPack,
  onSelectChar,
  onSwitchSource,
  onSaveProfile,
  onClearPack,
  onResetAll,
  onImportProfile,
  onRestoreBackup,
}) => {
  const [selectedSlot, setSelectedSlot] = useState<number>(0);
  const [draftStrokes, setDraftStrokes] = useState<StrokePoint[][]>([]);
  const [canvasHeight, setCanvasHeight] = useState<number>(280);
  const [palmRejection, setPalmRejection] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [statusError, setStatusError] = useState<string>('');
  const [pendingDialog, setPendingDialog] = useState<PendingDialog>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const isDemo = activeSource === 'demo';
  const activePack = useMemo(
    () => CHARACTER_PACKS.find((p) => p.id === selectedPackId) ?? CHARACTER_PACKS[0],
    [selectedPackId]
  );

  const charVariations = useMemo(
    () => profile.glyphs[selectedChar] ?? [],
    [profile.glyphs, selectedChar]
  );

  const mySavedTotal = useMemo(() => countSavedGlyphs(myProfile), [myProfile]);

  const packSavedCount = useMemo(
    () => activePack.chars.filter((ch) => (profile.glyphs[ch]?.length ?? 0) > 0).length,
    [activePack.chars, profile.glyphs]
  );

  // Clear stale save/error notifications when switching between My Handwriting and Demo
  useEffect(() => {
    setStatusMessage('');
    setStatusError('');
  }, [activeSource]);

  // Sync draft canvas strokes when switching character, variation slot, or profile source
  useEffect(() => {
    const existing = charVariations.find((v) => v.slotIndex === selectedSlot);
    if (existing) {
      setDraftStrokes(denormalizeStrokesToCanvas(existing, 440, canvasHeight));
    } else {
      setDraftStrokes([]);
    }
  }, [charVariations, selectedChar, selectedSlot, canvasHeight, activeSource]);

  // Progress counts
  const packTrainedCount = useMemo(
    () =>
      activePack.chars.filter((ch) => (profile.glyphs[ch]?.length ?? 0) >= TARGET_VARIATIONS)
        .length,
    [activePack.chars, profile.glyphs]
  );

  const coreTrainedCount = useMemo(
    () =>
      CORE_THAI_CHARS.filter((ch) => (profile.glyphs[ch]?.length ?? 0) >= 1).length,
    [profile.glyphs]
  );

  const coreTargetCompleteCount = useMemo(
    () =>
      CORE_THAI_CHARS.filter((ch) => (profile.glyphs[ch]?.length ?? 0) >= TARGET_VARIATIONS)
        .length,
    [profile.glyphs]
  );

  const notify = (msg: string, isError = false) => {
    if (isError) {
      setStatusError(msg);
      setStatusMessage('');
    } else {
      setStatusMessage(msg);
      setStatusError('');
    }
  };

  const handlePackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = CHARACTER_PACKS.findIndex((p) => p.id === selectedPackId);
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % CHARACTER_PACKS.length;
    if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + CHARACTER_PACKS.length) % CHARACTER_PACKS.length;
    if (e.key === 'Home') nextIdx = 0;
    if (e.key === 'End') nextIdx = CHARACTER_PACKS.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const targetPack = CHARACTER_PACKS[nextIdx];
      onSelectPack(targetPack.id);
      onSelectChar(targetPack.chars[0]);
      setSelectedSlot(0);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const handleUndo = () => {
    if (isDemo) return;
    setDraftStrokes((prev) => prev.slice(0, -1));
  };

  const handleClearSlot = () => {
    if (isDemo) return;
    setDraftStrokes([]);
    const existing = myProfile.glyphs[selectedChar] ?? [];
    const remaining = existing.filter((v) => v.slotIndex !== selectedSlot);
    if (remaining.length !== existing.length) {
      const nextGlyphs = { ...myProfile.glyphs };
      if (remaining.length === 0) {
        delete nextGlyphs[selectedChar];
      } else {
        nextGlyphs[selectedChar] = remaining;
      }
      onSaveProfile({ ...myProfile, glyphs: nextGlyphs });
      notify(`ล้างช่องที่ ${selectedSlot + 1} ของ "${selectedChar}" แล้ว`);
    }
  };

  const handleSaveAndNext = () => {
    if (isDemo) return;
    if (draftStrokes.length === 0) {
      notify('กรุณาวาดตัวอักษรก่อนกดบันทึก (Please draw strokes first)', true);
      return;
    }

    const normalized = normalizeStrokes(draftStrokes, canvasHeight, selectedChar);
    const variation: GlyphVariation = {
      id: `${selectedChar}-slot-${selectedSlot}-${Date.now()}`,
      slotIndex: selectedSlot,
      strokes: normalized.strokes,
      bounds: normalized.bounds,
      advanceWidth: normalized.advanceWidth,
      createdAt: new Date().toISOString(),
    };

    const existing = (myProfile.glyphs[selectedChar] ?? []).filter(
      (v) => v.slotIndex !== selectedSlot
    );
    const updatedList = [...existing, variation].sort((a, b) => a.slotIndex - b.slotIndex);

    onSaveProfile({
      ...myProfile,
      glyphs: {
        ...myProfile.glyphs,
        [selectedChar]: updatedList,
      },
    });

    // Advance slot 0 -> 1 -> 2, then move to the next character in the active pack
    if (selectedSlot < TARGET_VARIATIONS - 1) {
      const nextSlot = selectedSlot + 1;
      setSelectedSlot(nextSlot);
      notify(`บันทึก "${selectedChar}" รูปแบบที่ ${selectedSlot + 1} แล้ว`);
    } else {
      const charIdx = activePack.chars.indexOf(selectedChar);
      const nextChar = activePack.chars[(charIdx + 1) % activePack.chars.length];
      onSelectChar(nextChar);
      setSelectedSlot(0);
      notify(`บันทึก "${selectedChar}" ครบเป้าหมายแล้ว → ถัดไป "${nextChar}"`);
    }
  };

  const handleExportJson = () => {
    downloadProfileJson(isDemo ? profile : myProfile);
    notify(
      isDemo
        ? 'ส่งออกไฟล์ตัวอย่าง Demo JSON เรียบร้อยแล้ว'
        : 'ส่งออกไฟล์สำรองลายมือ JSON เรียบร้อยแล้ว'
    );
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = importProfileJson(text);
      const charCount = countSavedGlyphs(imported);
      setPendingDialog({ type: 'import-json', imported, charCount });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'นำเข้าไฟล์ไม่สำเร็จ', true);
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmAction = async () => {
    const dialog = pendingDialog;
    setPendingDialog(null);
    if (!dialog) return;

    if (dialog.type === 'clear-pack') {
      const removed = await onClearPack(activePack.chars, activePack.labelTh);
      setDraftStrokes([]);
      notify(
        removed > 0
          ? `ล้างหมวด "${activePack.shortLabelTh}" แล้ว (${removed} ตัวอักษร) · สำรองข้อมูลเดิมไว้แล้ว`
          : `ไม่มีลายมือที่บันทึกในหมวด "${activePack.shortLabelTh}"`
      );
      return;
    }

    if (dialog.type === 'reset-all') {
      await onResetAll();
      setDraftStrokes([]);
      notify('เริ่มใหม่ทั้งหมดแล้ว — สามารถกด "กู้คืนสำรองล่าสุด" ได้หากเปลี่ยนใจ');
      return;
    }

    if (dialog.type === 'import-json') {
      await onImportProfile(dialog.imported);
      notify(`นำเข้าโปรไฟล์สำเร็จ (${dialog.charCount} ตัวอักษร) · สำรองข้อมูลเดิมไว้แล้ว`);
      return;
    }

    if (dialog.type === 'restore-backup' && backupSnapshot) {
      await onRestoreBackup();
      notify(`กู้คืนลายมือจากสำรองล่าสุดแล้ว (${backupSnapshot.glyphCount} ตัวอักษร)`);
    }
  };

  const corePercent = Math.round((coreTargetCompleteCount / CORE_THAI_CHARS.length) * 100);
  const packPercent = Math.round((packTrainedCount / activePack.chars.length) * 100);

  return (
    <div className="space-y-4">
      {/* Read-only Demo Mode Banner */}
      {isDemo && (
        <div
          role="status"
          data-testid="demo-readonly-banner"
          className="flex flex-col gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950 shadow-xs sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div>
              <p className="font-bold">โหมดอ่านอย่างเดียว: ตัวอย่าง Demo (Read-only)</p>
              <p className="text-xs text-amber-900">
                ลายมือจริงของคุณ ({mySavedTotal} ตัวอักษร) ถูกแยกเก็บไว้อย่างปลอดภัยในเครื่องและไม่ถูกเขียนทับ
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="switch-back-mine-btn"
            onClick={() => onSwitchSource('mine')}
            className="touch-control shrink-0 rounded-xl bg-amber-800 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-amber-900"
          >
            กลับไปลายมือของฉัน
          </button>
        </div>
      )}

      {/* Progress & Profile Safety Action Header */}
      <section className="rounded-2xl border border-[#E2DCD0] bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-3">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-[#1F2430]">
                ความคืบหน้าชุดหลักภาษาไทย (Core Thai {CORE_THAI_CHARS.length} ตัว)
                {isDemo && (
                  <span className="ml-2 rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                    Demo
                  </span>
                )}
              </h2>
              <span
                data-testid="core-progress-text"
                className="text-sm font-semibold text-[#1A3C8B]"
              >
                {coreTrainedCount}/{CORE_THAI_CHARS.length} ตัวมีเส้น · ครบ {TARGET_VARIATIONS} แบบ {coreTargetCompleteCount}/{CORE_THAI_CHARS.length} ({corePercent}%)
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#ECE7DC]">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  isDemo ? 'bg-amber-600' : 'bg-[#1A3C8B]'
                }`}
                style={{ width: `${Math.max(corePercent, coreTrainedCount > 0 ? 4 : 0)}%` }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F0EBE0] pt-3">
            {/* Backup / Restore / Export / Import */}
            <div className="flex flex-wrap items-center gap-2">
              {backupSnapshot && (
                <button
                  type="button"
                  data-testid="restore-backup-btn"
                  disabled={isDemo}
                  onClick={() => setPendingDialog({ type: 'restore-backup' })}
                  className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#1A3C8B]/30 bg-[#E8EEF9] px-3 py-2 text-xs font-semibold text-[#1A3C8B] transition hover:bg-[#DCE6F7] disabled:cursor-not-allowed disabled:opacity-45"
                  title={`สำรองเมื่อ ${formatThaiTime(backupSnapshot.savedAt)}`}
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    กู้คืนสำรองล่าสุด ({backupSnapshot.glyphCount} ตัว · {formatThaiTime(backupSnapshot.savedAt)})
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={handleExportJson}
                className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-3 py-2 text-xs font-semibold text-[#1F2430] transition hover:bg-[#F1EDE4]"
              >
                <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>ส่งออก JSON</span>
              </button>

              <button
                type="button"
                data-testid="import-json-btn"
                disabled={isDemo}
                onClick={() => fileInputRef.current?.click()}
                className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-3 py-2 text-xs font-semibold text-[#1F2430] transition hover:bg-[#F1EDE4] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>นำเข้า JSON</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={handleImportFileChange}
              />
            </div>

            {/* Destructive Clear / Reset Controls (enabled only in ลายมือของฉัน mode) */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="clear-pack-btn"
                disabled={isDemo || packSavedCount === 0}
                onClick={() => setPendingDialog({ type: 'clear-pack' })}
                className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Eraser className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>ล้างเฉพาะหมวดนี้</span>
              </button>

              <button
                type="button"
                data-testid="reset-all-btn"
                disabled={isDemo || mySavedTotal === 0}
                onClick={() => setPendingDialog({ type: 'reset-all' })}
                className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800 transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>เริ่มใหม่ทั้งหมด</span>
              </button>
            </div>
          </div>
        </div>

        {(statusMessage || statusError) && (
          <div
            role="status"
            data-testid="train-status"
            className={`mt-3 flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium ${
              statusError
                ? 'border border-red-200 bg-red-50 text-red-800'
                : 'border border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            {!statusError && <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
            <span>{statusError || statusMessage}</span>
          </div>
        )}
      </section>

      {/* Main 2-column responsive layout */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Character Pack Selector */}
        <section className="min-w-0 rounded-2xl border border-[#E2DCD0] bg-white p-4 shadow-sm lg:col-span-5">
          <div
            role="tablist"
            aria-label="หมวดตัวอักษร Character packs"
            className="tablist-scroll border-b border-[#E8E2D5] pb-1"
            onKeyDown={handlePackKeyDown}
          >
            {CHARACTER_PACKS.map((pack, idx) => {
              const selected = pack.id === selectedPackId;
              return (
                <button
                  key={pack.id}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => {
                    onSelectPack(pack.id);
                    onSelectChar(pack.chars[0]);
                    setSelectedSlot(0);
                  }}
                  className={`tab-button touch-control whitespace-nowrap rounded-t-lg px-2 py-2 text-xs font-semibold transition ${
                    selected
                      ? 'text-[#1A3C8B]'
                      : 'text-[#5C6472] hover:text-[#1F2430]'
                  }`}
                >
                  {pack.shortLabelTh} ({pack.chars.length})
                </button>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between text-xs text-[#5C6472]">
            <span>{activePack.labelTh} · {activePack.labelEn}</span>
            <span className="font-semibold text-[#1A3C8B]">
              ครบ {TARGET_VARIATIONS} แบบ: {packTrainedCount}/{activePack.chars.length} ({packPercent}%)
            </span>
          </div>

          <div
            role="tabpanel"
            aria-label={activePack.labelTh}
            className="mt-3 grid max-h-[380px] grid-cols-5 gap-2 overflow-y-auto pr-1 sm:grid-cols-6 md:grid-cols-7 lg:grid-cols-6"
          >
            {activePack.chars.map((ch) => {
              const count = profile.glyphs[ch]?.length ?? 0;
              const isSelected = ch === selectedChar;
              const isComplete = count >= TARGET_VARIATIONS;
              return (
                <button
                  key={ch}
                  type="button"
                  onClick={() => {
                    onSelectChar(ch);
                    setSelectedSlot(0);
                  }}
                  className={`touch-control flex flex-col items-center justify-center rounded-xl border px-1 py-1.5 transition ${
                    isSelected
                      ? 'border-[#1A3C8B] bg-[#E8EEF9] text-[#1A3C8B] ring-2 ring-[#1A3C8B]/20'
                      : isComplete
                        ? 'border-emerald-200 bg-emerald-50/70 text-[#1F2430] hover:border-emerald-300'
                        : count > 0
                          ? 'border-amber-200 bg-amber-50/70 text-[#1F2430] hover:border-amber-300'
                          : 'border-[#E5DFD2] bg-[#FAF8F3] text-[#1F2430] hover:border-[#C7BFA9]'
                  }`}
                >
                  <span className="text-xl font-medium leading-none">{ch}</span>
                  <span
                    className={`mt-1 text-[10px] font-semibold ${
                      isComplete
                        ? 'text-emerald-700'
                        : count > 0
                          ? 'text-amber-700'
                          : 'text-[#858074]'
                    }`}
                  >
                    {count}/{count > TARGET_VARIATIONS ? MAX_VARIATIONS : TARGET_VARIATIONS}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Right: Apple Pencil Drawing Pad */}
        <section className="min-w-0 space-y-3 rounded-2xl border border-[#E2DCD0] bg-white p-4 shadow-sm lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#E8EEF9] text-3xl font-bold text-[#1A3C8B]">
                {selectedChar}
              </div>
              <div>
                <h3 className="text-base font-bold text-[#1F2430]">
                  ฝึกเขียนตัวอักษร "{selectedChar}"
                </h3>
                <p className="text-xs text-[#5C6472]">
                  รูปแบบที่ {selectedSlot + 1} / {MAX_VARIATIONS} (แนะนำ {TARGET_VARIATIONS} แบบเพื่อกันลายมือซ้ำ)
                </p>
              </div>
            </div>

            <label className="touch-control inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[#D8D0C0] bg-[#FAF8F3] px-3 py-1.5 text-xs font-semibold text-[#1F2430]">
              <input
                type="checkbox"
                checked={palmRejection}
                onChange={(e) => setPalmRejection(e.target.checked)}
                className="h-4 w-4 accent-[#1A3C8B]"
              />
              <PenTool className="h-3.5 w-3.5 text-[#1A3C8B]" aria-hidden="true" />
              <span>กันฝ่ามือ (Apple Pencil เท่านั้น)</span>
            </label>
          </div>

          <DrawingCanvas
            char={selectedChar}
            strokes={draftStrokes}
            onStrokesChange={setDraftStrokes}
            onCanvasHeightChange={setCanvasHeight}
            palmRejection={palmRejection}
            readOnly={isDemo}
          />

          {/* Variation Slots 1..5 */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs text-[#5C6472]">
              <span>ช่องรูปแบบลายมือ (Slots 1–5)</span>
              <span>คลิกช่องเพื่อดู{isDemo ? 'ตัวอย่าง' : 'หรือแก้ไข'}</span>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {Array.from({ length: MAX_VARIATIONS }).map((_, slotIdx) => {
                const variation = charVariations.find((v) => v.slotIndex === slotIdx);
                const isActive = slotIdx === selectedSlot;
                const isOptional = slotIdx >= TARGET_VARIATIONS;
                return (
                  <button
                    key={slotIdx}
                    type="button"
                    onClick={() => setSelectedSlot(slotIdx)}
                    className={`touch-control flex flex-col items-center justify-center rounded-xl border p-1.5 transition ${
                      isActive
                        ? 'border-[#1A3C8B] bg-[#E8EEF9] ring-2 ring-[#1A3C8B]/20'
                        : variation
                          ? 'border-emerald-200 bg-emerald-50/50 hover:border-emerald-300'
                          : isOptional
                            ? 'border-dashed border-[#D8D0C0] bg-[#FAF8F3]'
                            : 'border-[#E2DCD0] bg-[#FAF8F3] hover:border-[#C7BFA9]'
                    }`}
                  >
                    <span className="text-[10px] font-semibold text-[#5C6472]">
                      #{slotIdx + 1}{isOptional ? ' เสริม' : ''}
                    </span>
                    <div className="flex h-10 items-center justify-center">
                      <SlotThumbnail variation={variation} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleUndo}
                disabled={isDemo || draftStrokes.length === 0}
                className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#D8D0C0] bg-white px-3.5 py-2 text-sm font-medium text-[#1F2430] transition hover:bg-[#F1EDE4] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Undo2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>ย้อนกลับ (Undo)</span>
              </button>

              <button
                type="button"
                onClick={handleClearSlot}
                disabled={isDemo}
                className="touch-control inline-flex items-center gap-1.5 rounded-xl border border-[#D8D0C0] bg-white px-3.5 py-2 text-sm font-medium text-[#1F2430] transition hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Eraser className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>ล้างช่อง (Clear)</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="save-next-btn"
              disabled={isDemo}
              onClick={handleSaveAndNext}
              className="touch-control inline-flex items-center gap-1.5 rounded-xl bg-[#166534] px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[#14532D] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Save className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>บันทึกและถัดไป (Save & Next)</span>
            </button>
          </div>
        </section>
      </div>

      {/* Reusable In-App Accessible Confirmation Dialog (single active instance) */}
      <ConfirmDialog
        open={pendingDialog !== null}
        title={
          pendingDialog?.type === 'clear-pack'
            ? `ล้างเฉพาะหมวด "${activePack.shortLabelTh}"?`
            : pendingDialog?.type === 'reset-all'
              ? 'เริ่มใหม่ทั้งหมด (Reset All)?'
              : pendingDialog?.type === 'import-json'
                ? 'นำเข้าโปรไฟล์ JSON ทับของเดิม?'
                : pendingDialog?.type === 'restore-backup'
                  ? 'กู้คืนลายมือจากสำรองล่าสุด?'
                  : ''
        }
        description={
          pendingDialog?.type === 'clear-pack'
            ? `ลายมือที่บันทึกไว้ ${packSavedCount} ตัวอักษรในหมวด "${activePack.labelTh}" จะถูกลบออก`
            : pendingDialog?.type === 'reset-all'
              ? `ลายมือที่บันทึกไว้ทั้งหมด ${mySavedTotal} ตัวอักษรใน "ลายมือของฉัน" จะถูกล้างออก`
              : pendingDialog?.type === 'import-json'
                ? `ไฟล์นี้มีลายมือ ${pendingDialog.charCount} ตัวอักษร และจะแทนที่ข้อมูลปัจจุบัน (${mySavedTotal} ตัวอักษร) ใน "ลายมือของฉัน"`
                : pendingDialog?.type === 'restore-backup' && backupSnapshot
                  ? `จะกู้คืนลายมือจำนวน ${backupSnapshot.glyphCount} ตัวอักษร ที่สำรองไว้เมื่อ ${formatThaiTime(backupSnapshot.savedAt)}`
                  : ''
        }
        detail={
          pendingDialog?.type === 'clear-pack'
            ? mySavedTotal > 0
              ? 'ระบบจะบันทึกสำรองล่าสุด (backup_latest) ให้อัตโนมัติก่อนลบ สามารถกดกู้คืนได้ทันที'
              : undefined
            : pendingDialog?.type === 'reset-all'
              ? 'ระบบจะบันทึกสำรองล่าสุด (backup_latest) ให้อัตโนมัติก่อนเริ่มใหม่ คุณสามารถกดกู้คืนกลับมาได้'
              : pendingDialog?.type === 'import-json'
                ? 'ระบบจะบันทึกสำรองล่าสุด (backup_latest) ของข้อมูลปัจจุบันไว้ให้อัตโนมัติก่อนเขียนทับ'
                : pendingDialog?.type === 'restore-backup'
                  ? `ข้อมูลปัจจุบันใน "ลายมือของฉัน" (${mySavedTotal} ตัวอักษร) จะถูกแทนที่ด้วยสำรองล่าสุด`
                  : undefined
        }
        confirmLabel={
          pendingDialog?.type === 'clear-pack'
            ? 'ยืนยันล้างหมวดนี้'
            : pendingDialog?.type === 'reset-all'
              ? 'ยืนยันเริ่มใหม่ทั้งหมด'
              : pendingDialog?.type === 'import-json'
                ? 'ยืนยันนำเข้า JSON'
                : 'ยืนยันกู้คืน'
        }
        tone={pendingDialog?.type === 'restore-backup' ? 'primary' : 'danger'}
        onConfirm={() => {
          void handleConfirmAction();
        }}
        onCancel={() => setPendingDialog(null)}
      />
    </div>
  );
};
