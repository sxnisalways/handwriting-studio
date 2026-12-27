import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, PenLine, Sparkles, User } from 'lucide-react';
import { StudioWriter } from './components/StudioWriter';
import { TrainStudio } from './components/TrainStudio';
import { createSampleProfile } from './engine/sampleStrokes';
import {
  clearPackWithBackup,
  countSavedGlyphs,
  createEmptyProfile,
  importProfileWithBackup,
  loadBackupSnapshot,
  loadProfile,
  resetAllWithBackup,
  restoreFromBackupSnapshot,
  saveProfile,
} from './storage/profileDb';
import type {
  CharacterPackId,
  HandwritingProfile,
  ProfileBackupSnapshot,
  ProfileSource,
} from './types/handwriting';

type MainTab = 'train' | 'writer';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<MainTab>('train');
  const [activeSource, setActiveSource] = useState<ProfileSource>('mine');
  const [myProfile, setMyProfile] = useState<HandwritingProfile>(() => createEmptyProfile());
  const [backupSnapshot, setBackupSnapshot] = useState<ProfileBackupSnapshot | null>(null);
  const [selectedPackId, setSelectedPackId] = useState<CharacterPackId>('thai-consonants');
  const [selectedChar, setSelectedChar] = useState<string>('ก');
  const [hydrated, setHydrated] = useState<boolean>(false);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Demo profile is strictly in-memory and read-only; never written to IndexedDB.
  const demoProfile = useMemo(() => createSampleProfile(), []);
  const activeProfile = activeSource === 'demo' ? demoProfile : myProfile;

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadProfile(), loadBackupSnapshot()]).then(([loaded, backup]) => {
      if (!cancelled) {
        setMyProfile(loaded);
        setBackupSnapshot(backup);
        setHydrated(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveMyProfile = (next: HandwritingProfile) => {
    setMyProfile(next);
    void saveProfile(next);
  };

  const handleClearPack = async (packChars: string[]) => {
    const result = await clearPackWithBackup(myProfile, packChars);
    setMyProfile(result.nextProfile);
    if (result.backup) {
      setBackupSnapshot(result.backup);
    }
    return result.removedCount;
  };

  const handleResetAll = async () => {
    const result = await resetAllWithBackup(myProfile);
    setMyProfile(result.nextProfile);
    if (result.backup) {
      setBackupSnapshot(result.backup);
    }
  };

  const handleImportProfile = async (imported: HandwritingProfile) => {
    const result = await importProfileWithBackup(myProfile, imported);
    setMyProfile(result.nextProfile);
    if (result.backup) {
      setBackupSnapshot(result.backup);
    }
  };

  const handleRestoreBackup = async () => {
    if (!backupSnapshot) return;
    const restored = await restoreFromBackupSnapshot(backupSnapshot);
    setMyProfile(restored);
    setActiveSource('mine');
  };

  const handleJumpToTrainChar = (packId: CharacterPackId, char: string) => {
    setSelectedPackId(packId);
    setSelectedChar(char);
    setActiveSource('mine');
    setActiveTab('train');
  };

  const myTrainedTotal = useMemo(() => countSavedGlyphs(myProfile), [myProfile]);

  const handleMainTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const order: MainTab[] = ['train', 'writer'];
    const idx = order.indexOf(activeTab);
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % order.length;
    if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + order.length) % order.length;
    if (e.key === 'Home') nextIdx = 0;
    if (e.key === 'End') nextIdx = order.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      setActiveTab(order[nextIdx]);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1F2430]">
      <header className="safe-header sticky top-0 z-20 border-b border-[#E2DCD0] bg-[#F7F5F0]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 pb-2">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2.5">
              <img
                src="/icon.svg"
                alt="Handwriting Studio Logo"
                className="h-9 w-9 shrink-0 rounded-xl shadow-sm"
              />
              <div className="min-w-0">
                <h1 className="text-base font-bold leading-tight text-[#1A3C8B] sm:text-lg">
                  Handwriting Studio
                </h1>
                <p className="text-[11px] text-[#5C6472]" data-testid="header-profile-summary">
                  สตูดิโอลายมือ Apple Pencil ·{' '}
                  {hydrated ? `${myTrainedTotal} ตัวอักษรที่บันทึกแล้ว` : 'กำลังโหลด...'}
                </p>
              </div>
            </div>

            {/* Active Profile Switcher (Non-Destructive: My Handwriting vs Read-Only Demo) */}
            <div
              role="group"
              aria-label="เลือกชุดลายมือ Active Profile Switcher"
              className="inline-flex w-fit items-center gap-1 rounded-xl border border-[#DDD6C7] bg-[#ECE7DC] p-1"
            >
              <button
                type="button"
                data-testid="profile-source-mine"
                aria-pressed={activeSource === 'mine'}
                onClick={() => setActiveSource('mine')}
                className={`touch-control inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                  activeSource === 'mine'
                    ? 'bg-white text-[#1A3C8B] shadow-xs'
                    : 'text-[#5C6472] hover:text-[#1F2430]'
                }`}
              >
                <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>ลายมือของฉัน</span>
              </button>

              <button
                type="button"
                data-testid="profile-source-demo"
                aria-pressed={activeSource === 'demo'}
                onClick={() => setActiveSource('demo')}
                className={`touch-control inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                  activeSource === 'demo'
                    ? 'bg-amber-100 text-amber-950 shadow-xs ring-1 ring-amber-300'
                    : 'text-[#5C6472] hover:text-[#1F2430]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>ตัวอย่าง Demo</span>
              </button>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="โหมดทำงานหลัก Main Workspace"
            className="tablist-scroll gap-1 border-t border-[#E6E0D3] pt-1.5"
            onKeyDown={handleMainTabKeyDown}
          >
            <button
              ref={(el) => {
                tabRefs.current[0] = el;
              }}
              type="button"
              role="tab"
              id="tab-train"
              data-testid="tab-train"
              aria-selected={activeTab === 'train'}
              tabIndex={activeTab === 'train' ? 0 : -1}
              onClick={() => setActiveTab('train')}
              className={`tab-button touch-control inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-semibold transition ${
                activeTab === 'train'
                  ? 'bg-white text-[#1A3C8B] shadow-xs'
                  : 'text-[#5C6472] hover:bg-[#ECE7DC] hover:text-[#1F2430]'
              }`}
            >
              <PenLine className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>ฝึกเขียน / Train Studio</span>
            </button>

            <button
              ref={(el) => {
                tabRefs.current[1] = el;
              }}
              type="button"
              role="tab"
              id="tab-writer"
              data-testid="tab-writer"
              aria-selected={activeTab === 'writer'}
              tabIndex={activeTab === 'writer' ? 0 : -1}
              onClick={() => setActiveTab('writer')}
              className={`tab-button touch-control inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-semibold transition ${
                activeTab === 'writer'
                  ? 'bg-white text-[#1A3C8B] shadow-xs'
                  : 'text-[#5C6472] hover:bg-[#ECE7DC] hover:text-[#1F2430]'
              }`}
            >
              <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>เขียนเอกสาร / Studio Writer</span>
            </button>
          </div>
        </div>
      </header>

      <main className="safe-main mx-auto max-w-6xl pt-4">
        {activeTab === 'train' ? (
          <div role="tabpanel" aria-labelledby="tab-train">
            <TrainStudio
              profile={activeProfile}
              myProfile={myProfile}
              activeSource={activeSource}
              backupSnapshot={backupSnapshot}
              selectedPackId={selectedPackId}
              selectedChar={selectedChar}
              onSelectPack={setSelectedPackId}
              onSelectChar={setSelectedChar}
              onSwitchSource={setActiveSource}
              onSaveProfile={handleSaveMyProfile}
              onClearPack={handleClearPack}
              onResetAll={handleResetAll}
              onImportProfile={handleImportProfile}
              onRestoreBackup={handleRestoreBackup}
            />
          </div>
        ) : (
          <div role="tabpanel" aria-labelledby="tab-writer">
            <StudioWriter
              profile={activeProfile}
              activeSource={activeSource}
              onSwitchSource={setActiveSource}
              onJumpToTrainChar={handleJumpToTrainChar}
            />
          </div>
        )}
      </main>
    </div>
  );
};

export default App;
