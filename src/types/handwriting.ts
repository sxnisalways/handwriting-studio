export type StrokePoint = [x: number, y: number, pressure: number];

export interface StrokeBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface GlyphVariation {
  id: string;
  slotIndex: number; // 0..4
  strokes: StrokePoint[][];
  bounds: StrokeBounds;
  advanceWidth: number;
  createdAt: string;
}

export interface HandwritingProfile {
  version: 1;
  id: string;
  name: string;
  updatedAt: string;
  glyphs: Record<string, GlyphVariation[]>;
}

export type CharacterPackId =
  | 'thai-consonants'
  | 'thai-vowels-marks'
  | 'digits-punctuation'
  | 'english';

export interface CharacterPack {
  id: CharacterPackId;
  labelTh: string;
  labelEn: string;
  shortLabelTh: string;
  chars: string[];
  requiredForCore: boolean;
}

export type PaperTemplate = 'lined-cream' | 'lined-white' | 'grid' | 'blank';

export interface InkPreset {
  id: 'blue' | 'black' | 'red';
  labelTh: string;
  labelEn: string;
  color: string;
}

export interface HumanizerSettings {
  seed: number;
  sizeJitter: number; // 0..10 (%)
  tiltJitter: number; // 0..5 (deg)
  spacingJitter: number; // 0..12 (%)
  baselineDrift: number; // 0..100 (%)
}

export interface WriterSettings {
  paperTemplate: PaperTemplate;
  inkColor: string;
  penWidth: number;
  fontSize: number;
  lineHeight: number;
  snapToLines: boolean;
}

export const INK_PRESETS: InkPreset[] = [
  { id: 'blue', labelTh: 'น้ำเงิน', labelEn: 'Blue', color: '#1A3C8B' },
  { id: 'black', labelTh: 'ดำ', labelEn: 'Black', color: '#1E1E1E' },
  { id: 'red', labelTh: 'แดง', labelEn: 'Red', color: '#C62828' },
];

export const DEFAULT_HUMANIZER_SETTINGS: HumanizerSettings = {
  seed: 20260418,
  sizeJitter: 4,
  tiltJitter: 2,
  spacingJitter: 6,
  baselineDrift: 35,
};

export const DEFAULT_WRITER_SETTINGS: WriterSettings = {
  paperTemplate: 'lined-cream',
  inkColor: '#1A3C8B',
  penWidth: 1.15,
  fontSize: 18,
  lineHeight: 28,
  snapToLines: true,
};

export type ProfileSource = 'mine' | 'demo';

export type BackupReason = 'reset-all' | 'clear-pack' | 'import-json' | 'manual';

export interface ProfileBackupSnapshot {
  savedAt: string;
  reason: BackupReason;
  glyphCount: number;
  profile: HandwritingProfile;
}

export type WriterMode = 'paper' | 'pdf-overlay';

export interface OverlayBox {
  id: string;
  pageIndex: number; // 0-based
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  text: string;
  fontSize: number;
  lineHeight: number;
  inkColor: string;
  penWidth: number;
}

