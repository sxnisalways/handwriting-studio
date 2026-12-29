import { describe, expect, it, afterEach } from 'vitest';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import {
  HEADING_UNDERLINE_COLOR,
  getPaperPalette,
  layoutDocument,
} from '../src/engine/layoutEngine';
import { renderPageToCanvas } from '../src/engine/paperRenderer';
import { exportLayoutToVectorPdf } from '../src/engine/pdfExporter';
import {
  UI_SETTINGS_STORAGE_KEY,
  loadPersistedUiSettings,
  savePersistedUiSettings,
} from '../src/components/StudioWriter';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  INK_PRESETS,
  type PaperTemplate,
} from '../src/types/handwriting';

describe('TASK-013: No Vertical Red Margin Line, Exact GoodNotes Colors, --- Page Break & Settings Persistence', () => {
  const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage'
  );
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'window'
  );

  afterEach(() => {
    if (originalLocalStorageDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor);
    }
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    }
    try {
      window.localStorage.removeItem(UI_SETTINGS_STORAGE_KEY);
    } catch {
      // ignore if mocked/unavailable
    }
  });

  it('AC-1: disables vertical red margin line on lined-cream, lined-white, and yellow-legal while keeping cornell intact', () => {
    const noMarginTemplates: PaperTemplate[] = ['lined-cream', 'lined-white', 'yellow-legal'];
    for (const tpl of noMarginTemplates) {
      const palette = getPaperPalette(tpl);
      expect(palette.showMarginLine).toBe(false);
      expect(palette.showHorizontalLines).toBe(true);
    }
    expect(getPaperPalette('yellow-legal').doubleMarginLine).toBe(false);

    const cornell = getPaperPalette('cornell');
    expect(cornell.isCornell).toBe(true);
    expect(cornell.showHorizontalLines).toBe(true);
  });

  it('AC-1: renderPageToCanvas does not draw vertical red margin line on lined-cream/lined-white/yellow-legal, but keeps Cornell divider', () => {
    const profile = createSampleProfile();

    const makeMockCanvas = () => {
      const strokedColors: string[] = [];
      let currentStroke = '';
      const ctx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'round',
        lineJoin: 'round',
        globalAlpha: 1,
        font: '',
        textAlign: 'left',
        setTransform() {},
        fillRect() {},
        beginPath() {
          currentStroke = String(this.strokeStyle);
        },
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        arc() {},
        fill() {},
        fillText() {},
        save() {},
        restore() {},
        stroke() {
          strokedColors.push(currentStroke);
        },
      };
      const canvas = {
        width: 0,
        height: 0,
        style: { width: '', height: '' },
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
      return { canvas, strokedColors };
    };

    for (const tpl of ['lined-cream', 'lined-white', 'yellow-legal'] as PaperTemplate[]) {
      const settings = { ...DEFAULT_WRITER_SETTINGS, paperTemplate: tpl };
      const layout = layoutDocument('ทดสอบ', profile, settings, DEFAULT_HUMANIZER_SETTINGS);
      const { canvas, strokedColors } = makeMockCanvas();
      renderPageToCanvas(canvas, layout.pages[0], settings, 600);
      const marginColor = getPaperPalette(tpl).marginLineColor;
      expect(strokedColors).not.toContain(marginColor);
    }

    // Cornell keeps its cue divider stroked with marginLineColor
    const cornellSettings = { ...DEFAULT_WRITER_SETTINGS, paperTemplate: 'cornell' as PaperTemplate };
    const cornellLayout = layoutDocument('ทดสอบ', profile, cornellSettings, DEFAULT_HUMANIZER_SETTINGS);
    const cornellMock = makeMockCanvas();
    renderPageToCanvas(cornellMock.canvas, cornellLayout.pages[0], cornellSettings, 600);
    expect(cornellMock.strokedColors).toContain(getPaperPalette('cornell').marginLineColor);
  });

  it('AC-2: INK_PRESETS, DEFAULT_WRITER_SETTINGS.inkColor, and HEADING_UNDERLINE_COLOR match exact GoodNotes colors', () => {
    const byId = Object.fromEntries(INK_PRESETS.map((p) => [p.id, p.color]));
    expect(byId.blue).toBe('#05458D');
    expect(byId.black).toBe('#000000');
    expect(byId.red).toBe('#C60708');
    expect(DEFAULT_WRITER_SETTINGS.inkColor).toBe('#05458D');
    expect(HEADING_UNDERLINE_COLOR).toBe('#C60708');

    const profile = createSampleProfile();
    const layout = layoutDocument('# หัวข้อ', profile, DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS);
    expect(layout.pages[0].lines[0].underline?.color).toBe('#C60708');
  });

  it('AC-3: --- splits input into exact 2 pages with zero dash glyphs and accurate sourceStart/sourceEnd', async () => {
    const profile = createSampleProfile();
    const input = '# บทที่ 1\nเนื้อหา\n---\n# บทที่ 2\nเนื้อหา';
    const layout = layoutDocument(input, profile, DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS);

    expect(layout.pageCount).toBe(2);
    expect(layout.pages).toHaveLength(2);
    expect(layout.pages[0].lines).toHaveLength(2);
    expect(layout.pages[1].lines).toHaveLength(2);

    // No `-` glyphs rendered from the break line
    const allChars = layout.pages.flatMap((p) => p.lines.flatMap((l) => l.glyphs.map((g) => g.char)));
    expect(allChars).not.toContain('-');

    // Page 2 starts at the exact top baseline (no wasted blank line after ---)
    expect(layout.pages[1].lines[0].baselineYPt).toBeCloseTo(layout.pages[0].lines[0].baselineYPt, 2);

    // Tap-to-edit source slices stay accurate before and after ---
    const p1Line0 = layout.pages[0].lines[0];
    const p1Line1 = layout.pages[0].lines[1];
    const p2Line0 = layout.pages[1].lines[0];
    const p2Line1 = layout.pages[1].lines[1];
    expect(input.slice(p1Line0.sourceStart, p1Line0.sourceEnd)).toBe('บทที่ 1');
    expect(input.slice(p1Line1.sourceStart, p1Line1.sourceEnd)).toBe('เนื้อหา');
    expect(input.slice(p2Line0.sourceStart, p2Line0.sourceEnd)).toBe('บทที่ 2');
    expect(input.slice(p2Line1.sourceStart, p2Line1.sourceEnd)).toBe('เนื้อหา');

    // PDF export produces a valid 2-page PDF
    const pdfBytes = await exportLayoutToVectorPdf(layout, DEFAULT_WRITER_SETTINGS);
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
    const header = new TextDecoder().decode(pdfBytes.slice(0, 8));
    expect(header.startsWith('%PDF-')).toBe(true);
  });

  it('AC-3: ignores leading, consecutive, trailing --- and blank lines immediately after ---', () => {
    const profile = createSampleProfile();
    const input = '---\n---\nหน้าแรก\n---\n---\n\nหน้าที่สอง\n---';
    const layout = layoutDocument(input, profile, DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS);

    expect(layout.pageCount).toBe(2);
    expect(layout.pages[0].lines).toHaveLength(1);
    expect(layout.pages[1].lines).toHaveLength(1);
    expect(layout.pages[0].lines[0].sourceText).toBe('หน้าแรก');
    expect(layout.pages[1].lines[0].sourceText).toBe('หน้าที่สอง');
    expect(layout.pages[1].lines[0].baselineYPt).toBeCloseTo(layout.pages[0].lines[0].baselineYPt, 2);
  });

  it('AC-4: persists and restores WriterSettings and HumanizerSettings safely via localStorage', () => {
    const customWriter = {
      ...DEFAULT_WRITER_SETTINGS,
      pageOrientation: 'landscape' as const,
      lineHeight: 23,
      penPreset: 'fountain' as const,
      inkColor: '#000000',
      paperTemplate: 'lined-white' as PaperTemplate,
      snapToLines: false,
    };
    const customHumanizer = {
      ...DEFAULT_HUMANIZER_SETTINGS,
      seed: 123456,
      microMorph: 80,
      opticalKerning: false,
    };

    savePersistedUiSettings(customWriter, customHumanizer);
    const loaded = loadPersistedUiSettings();
    expect(loaded.writerSettings).toEqual(customWriter);
    expect(loaded.humanizerSettings).toEqual(customHumanizer);
  });

  it('AC-4: falls back gracefully on malformed JSON, invalid field types, and blocked localStorage', () => {
    window.localStorage.setItem(UI_SETTINGS_STORAGE_KEY, '{not-valid-json');
    expect(loadPersistedUiSettings()).toEqual({
      writerSettings: DEFAULT_WRITER_SETTINGS,
      humanizerSettings: DEFAULT_HUMANIZER_SETTINGS,
    });

    window.localStorage.setItem(
      UI_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        writerSettings: {
          paperTemplate: 'nonexistent',
          inkColor: 'red-not-hex',
          pageOrientation: 'diagonal',
          lineHeight: 9999,
          penPreset: 'laser',
        },
        humanizerSettings: {
          sizeJitter: -50,
          opticalKerning: 'yes',
        },
      })
    );
    const sanitized = loadPersistedUiSettings();
    expect(sanitized.writerSettings.paperTemplate).toBe(DEFAULT_WRITER_SETTINGS.paperTemplate);
    expect(sanitized.writerSettings.inkColor).toBe(DEFAULT_WRITER_SETTINGS.inkColor);
    expect(sanitized.writerSettings.pageOrientation).toBe(DEFAULT_WRITER_SETTINGS.pageOrientation);
    expect(sanitized.writerSettings.lineHeight).toBe(60); // clamped
    expect(sanitized.writerSettings.penPreset).toBe(DEFAULT_WRITER_SETTINGS.penPreset);
    expect(sanitized.humanizerSettings.sizeJitter).toBe(0); // clamped
    expect(sanitized.humanizerSettings.opticalKerning).toBe(DEFAULT_HUMANIZER_SETTINGS.opticalKerning);

    // Simulate blocked localStorage (e.g. strict private browsing)
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: throwingStorage,
    });
    expect(() => savePersistedUiSettings(DEFAULT_WRITER_SETTINGS, DEFAULT_HUMANIZER_SETTINGS)).not.toThrow();
    expect(loadPersistedUiSettings()).toEqual({
      writerSettings: DEFAULT_WRITER_SETTINGS,
      humanizerSettings: DEFAULT_HUMANIZER_SETTINGS,
    });
  });
});
