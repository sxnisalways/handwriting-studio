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

export type PageOrientation = 'portrait' | 'landscape';

export type PaperTemplate =
  | 'lined-cream'
  | 'lined-white'
  | 'dotted'
  | 'grid'
  | 'cornell'
  | 'yellow-legal'
  | 'blank';

export interface InkPreset {
  id: 'blue' | 'black' | 'red';
  labelTh: string;
  labelEn: string;
  color: string;
}

export type PenPreset = 'ballpen' | 'fountain' | 'pencil';

export interface PenPresetConfig {
  id: PenPreset;
  labelTh: string;
  labelEn: string;
  simulatePressure: boolean;
  thinning: number;
  smoothing: number;
  streamline: number;
  startTaper: number;
  endTaper: number;
  opacity: number;
}

export const PEN_PRESETS: PenPresetConfig[] = [
  {
    id: 'ballpen',
    labelTh: 'ปากกาลูกลื่น',
    labelEn: 'Ball Pen',
    simulatePressure: false,
    thinning: 0,
    smoothing: 0.5,
    streamline: 0.45,
    startTaper: 0,
    endTaper: 0,
    opacity: 1.0,
  },
  {
    id: 'fountain',
    labelTh: 'ปากกาหมึกซึม',
    labelEn: 'Fountain',
    simulatePressure: true,
    thinning: 0.42,
    smoothing: 0.55,
    streamline: 0.48,
    startTaper: 0.7,
    endTaper: 0.9,
    opacity: 1.0,
  },
  {
    id: 'pencil',
    labelTh: 'ดินสอ',
    labelEn: 'Pencil',
    simulatePressure: false,
    thinning: 0.16,
    smoothing: 0.48,
    streamline: 0.42,
    startTaper: 0,
    endTaper: 0,
    opacity: 0.84,
  },
];

export function getPenPresetConfig(preset?: PenPreset): PenPresetConfig {
  return PEN_PRESETS.find((p) => p.id === preset) ?? PEN_PRESETS[0];
}

export interface HumanizerSettings {
  seed: number;
  sizeJitter: number; // 0..10 (%)
  tiltJitter: number; // 0..5 (deg)
  spacingJitter: number; // 0..12 (%)
  baselineDrift: number; // 0..100 (%)
  microMorph?: number; // 0..100, default 55
  slantMomentum?: number; // 0..100, default 55
  marginDrift?: number; // 0..100, default 8
  opticalKerning?: boolean; // default true
}

export interface WriterSettings {
  paperTemplate: PaperTemplate;
  inkColor: string;
  penWidth: number;
  fontSize: number;
  lineHeight: number;
  snapToLines: boolean;
  penPreset?: PenPreset; // default 'ballpen'
  pageOrientation?: PageOrientation; // default 'portrait'
  letterSpacing?: number; // -10..40 (% of x-height extra horizontal breathing room per cluster, default 10)
  toneHeightOffset?: number; // -30..30 (% of x-height vertical nudge for tone/top marks, default 0)
  naturalWrap?: boolean; // default true (organic Thai right-edge wrapping with micro-squeeze & cluster-safe break)
}

export const INK_PRESETS: InkPreset[] = [
  { id: 'blue', labelTh: 'น้ำเงิน', labelEn: 'Blue', color: '#1A3C8B' },
  { id: 'black', labelTh: 'ดำ', labelEn: 'Black', color: '#1E1E1E' },
  { id: 'red', labelTh: 'แดง', labelEn: 'Red', color: '#C62828' },
];

export const DEFAULT_HUMANIZER_SETTINGS: HumanizerSettings = {
  seed: 20260418,
  sizeJitter: 6,
  tiltJitter: 3,
  spacingJitter: 6,
  baselineDrift: 8,
  microMorph: 55,
  slantMomentum: 55,
  marginDrift: 8,
  opticalKerning: true,
};

export const DEFAULT_WRITER_SETTINGS: WriterSettings = {
  paperTemplate: 'lined-cream',
  inkColor: '#1A3C8B',
  penWidth: 1.15,
  fontSize: 18,
  lineHeight: 28,
  snapToLines: true,
  penPreset: 'ballpen',
  pageOrientation: 'portrait',
  letterSpacing: 10,
  toneHeightOffset: 0,
  naturalWrap: true,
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
  penPreset?: PenPreset;
}

