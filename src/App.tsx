import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, PenLine } from 'lucide-react';
import { StudioWriter } from './components/StudioWriter';
import { TrainStudio } from './components/TrainStudio';
import { createEmptyProfile, loadProfile, saveProfile } from './storage/profileDb';
import type { CharacterPackId, HandwritingProfile } from './types/handwriting';

type MainTab = 'train' | 'writer';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<MainTab>('train');
  const [profile, setProfile] = useState<HandwritingProfile>(() => createEmptyProfile());
  const [selectedPackId, setSelectedPackId] = useState<CharacterPackId>('thai-consonants');
  const [selectedChar, setSelectedChar] = useState<string>('ก');
  const [hydrated, setHydrated] = useState<boolean>(false);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    let cancelled = false;
    loadProfile().then((loaded) => {
      if (!cancelled) {
        setProfile(loaded);
        setHydrated(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveProfile = (next: HandwritingProfile) => {
    setProfile(next);
    void saveProfile(next);
  };

  const handleJumpToTrainChar = (packId: CharacterPackId, char: string) => {
    setSelectedPackId(packId);
    setSelectedChar(char);
    setActiveTab('train');
  };

  const trainedTotal = useMemo(
    () => Object.values(profile.glyphs).filter((vars) => vars.length > 0).length,
    [profile.glyphs]
  );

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
        <div className="mx-auto flex max-w-6xl flex-col gap-2 pb-2 sm:flex-row sm:items-center sm:justify-between">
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
              <p className="text-[11px] text-[#5C6472]">
                สตูดิโอลายมือ Apple Pencil · {hydrated ? `${trainedTotal} ตัวอักษรที่บันทึกแล้ว` : 'กำลังโหลด...'}
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="โหมดทำงานหลัก Main Workspace"
            className="tablist-scroll gap-1"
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
              profile={profile}
              selectedPackId={selectedPackId}
              selectedChar={selectedChar}
              onSelectPack={setSelectedPackId}
              onSelectChar={setSelectedChar}
              onSaveProfile={handleSaveProfile}
            />
          </div>
        ) : (
          <div role="tabpanel" aria-labelledby="tab-writer">
            <StudioWriter
              profile={profile}
              onJumpToTrainChar={handleJumpToTrainChar}
            />
          </div>
        )}
      </main>
    </div>
  );
};

export default App;
