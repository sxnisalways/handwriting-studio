import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudioWriter } from '../src/components/StudioWriter';
import { SAMPLE_THAI_PARAGRAPH } from '../src/data/characterPacks';
import {
  CENTERLINE_SIMPLIFY_TOLERANCE_PT,
  layoutDocument,
  layoutOverlayBox,
} from '../src/engine/layoutEngine';
import { renderPageToCanvas } from '../src/engine/paperRenderer';
import {
  exportLayoutToVectorPdf,
  exportOverlayToVectorPdf,
  generateSampleWorksheetPdf,
} from '../src/engine/pdfExporter';
import { computeInkBoundsPt } from '../src/engine/pngExporter';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  type OverlayBox,
} from '../src/types/handwriting';

async function inflatePdfBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  try {
    const stream = new Response(copy).body!.pipeThrough(new DecompressionStream('deflate'));
    return await new Response(stream).text();
  } catch {
    return new TextDecoder().decode(copy);
  }
}

async function decodePageStreams(doc: PDFDocument, pageIndex: number): Promise<string[]> {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const decoded: string[] = [];

  const pushStream = async (obj: unknown) => {
    if (obj instanceof PDFRawStream) {
      decoded.push(await inflatePdfBytes(obj.contents));
    }
  };

  if (contents) {
    const looked = doc.context.lookup(contents);
    if (looked && 'asArray' in looked && typeof looked.asArray === 'function') {
      for (const ref of looked.asArray()) {
        await pushStream(doc.context.lookup(ref));
      }
    } else {
      await pushStream(looked);
    }
  }
  return decoded;
}

function makeFakeCanvasContext() {
  const strokeCaps: string[] = [];
  const strokeJoins: string[] = [];
  const lineWidths: number[] = [];
  const stroke = vi.fn(() => {
    strokeCaps.push(ctx.lineCap);
    strokeJoins.push(ctx.lineJoin);
    lineWidths.push(ctx.lineWidth);
  });
  const fill = vi.fn();
  const ctx = {
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    fill,
    stroke,
    fillText: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
  };
  return { ctx, stroke, fill, strokeCaps, strokeJoins, lineWidths };
}

describe('TASK-009 — True round-capped vector centerline ballpen & straight GoodNotes alignment', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('AC-1: emits centerlinePaths + strokeWidth for ballpen in layoutDocument and layoutOverlayBox, and svgPaths for fountain/pencil', () => {
    expect(CENTERLINE_SIMPLIFY_TOLERANCE_PT).toBeLessThanOrEqual(0.08);
    const profile = createSampleProfile();
    const sample = 'ป ส น ท ต ด ง ก ม อ ฤ น้ำ ขึ้น';

    const ballLayout = layoutDocument(
      sample,
      profile,
      { ...DEFAULT_WRITER_SETTINGS, penPreset: 'ballpen' },
      DEFAULT_HUMANIZER_SETTINGS
    );
    const ballGlyphs = ballLayout.pages[0].lines.flatMap((l) => l.glyphs);
    expect(ballGlyphs.length).toBeGreaterThan(10);
    for (const g of ballGlyphs) {
      expect(g.centerlinePaths && g.centerlinePaths.length > 0).toBe(true);
      expect(g.strokeWidth).toBeGreaterThan(0);
      expect(g.svgPaths).toEqual([]);
      for (const p of g.centerlinePaths!) {
        expect(p.startsWith('M')).toBe(true);
        expect(p).toContain('L');
        expect(p).not.toContain('Z');
      }
    }

    for (const preset of ['fountain', 'pencil'] as const) {
      const laid = layoutDocument(
        sample,
        profile,
        { ...DEFAULT_WRITER_SETTINGS, penPreset: preset },
        DEFAULT_HUMANIZER_SETTINGS
      );
      const glyphs = laid.pages[0].lines.flatMap((l) => l.glyphs);
      for (const g of glyphs) {
        expect(g.svgPaths.length).toBeGreaterThan(0);
        expect(g.centerlinePaths).toBeUndefined();
      }
    }

    const baseBox: OverlayBox = {
      id: 'cl-overlay',
      pageIndex: 0,
      xPt: 40,
      yPt: 80,
      widthPt: 400,
      heightPt: 120,
      text: sample,
      fontSize: 16,
      lineHeight: 28,
      inkColor: '#1A3C8B',
      penWidth: 1.15,
      penPreset: 'ballpen',
    };
    const ballOverlay = layoutOverlayBox(baseBox, profile, DEFAULT_HUMANIZER_SETTINGS);
    expect(ballOverlay.glyphs.length).toBeGreaterThan(10);
    for (const g of ballOverlay.glyphs) {
      expect(g.centerlinePaths && g.centerlinePaths.length > 0).toBe(true);
      expect(g.strokeWidth).toBeGreaterThan(0);
      expect(g.svgPaths).toEqual([]);
    }

    const fountainOverlay = layoutOverlayBox(
      { ...baseBox, penPreset: 'fountain' },
      profile,
      DEFAULT_HUMANIZER_SETTINGS
    );
    for (const g of fountainOverlay.glyphs) {
      expect(g.svgPaths.length).toBeGreaterThan(0);
      expect(g.centerlinePaths).toBeUndefined();
    }
  });

  it('AC-1: paperRenderer calls ctx.stroke() with round caps/joins for ballpen and ctx.fill() for fountain/pencil', () => {
    const profile = createSampleProfile();
    vi.stubGlobal('Path2D', class MockPath2D { d: string; constructor(d: string) { this.d = d; } });

    const ballSettings = { ...DEFAULT_WRITER_SETTINGS, penPreset: 'ballpen' as const };
    const ballLayout = layoutDocument('ปสนทตดงกมอ', profile, ballSettings, DEFAULT_HUMANIZER_SETTINGS);
    const ballFake = makeFakeCanvasContext();
    const ballCanvas = {
      width: 0,
      height: 0,
      style: { width: '', height: '' },
      getContext: vi.fn(() => ballFake.ctx),
    } as unknown as HTMLCanvasElement;

    renderPageToCanvas(ballCanvas, ballLayout.pages[0], ballSettings, 600);
    expect(ballFake.stroke).toHaveBeenCalled();
    expect(ballFake.fill).not.toHaveBeenCalled();
    // Every glyph stroke call (after ruled lines) must use round caps & joins
    expect(ballFake.strokeCaps.slice(-10).every((c) => c === 'round')).toBe(true);
    expect(ballFake.strokeJoins.slice(-10).every((j) => j === 'round')).toBe(true);

    const fountainSettings = { ...DEFAULT_WRITER_SETTINGS, penPreset: 'fountain' as const };
    const fountainLayout = layoutDocument('ปสนทตดงกมอ', profile, fountainSettings, DEFAULT_HUMANIZER_SETTINGS);
    const fountainFake = makeFakeCanvasContext();
    const fountainCanvas = {
      width: 0,
      height: 0,
      style: { width: '', height: '' },
      getContext: vi.fn(() => fountainFake.ctx),
    } as unknown as HTMLCanvasElement;

    renderPageToCanvas(fountainCanvas, fountainLayout.pages[0], fountainSettings, 600);
    expect(fountainFake.fill).toHaveBeenCalled();
  });

  it('AC-1 & AC-3: pdfExporter emits 1 J, 1 j, and S stroke operators for ballpen (< 832,456 B) while fountain/pencil keep filled outlines', async () => {
    const profile = createSampleProfile();

    // 1. Paper mode — ballpen
    const ballSettings = { ...DEFAULT_WRITER_SETTINGS, penPreset: 'ballpen' as const };
    const ballLayout = layoutDocument(SAMPLE_THAI_PARAGRAPH, profile, ballSettings, DEFAULT_HUMANIZER_SETTINGS);
    const ballBytes = await exportLayoutToVectorPdf(ballLayout, ballSettings);
    expect(ballBytes.byteLength).toBeLessThan(1_048_576);
    expect(ballBytes.byteLength).toBeLessThanOrEqual(832_456);

    const ballDoc = await PDFDocument.load(ballBytes);
    const ballStreams = await decodePageStreams(ballDoc, 0);
    const ballInkStream = ballStreams.find((s) => s.includes('1 J') && s.includes('1 j') && s.includes(' RG'));
    expect(ballInkStream).toBeDefined();
    expect(ballInkStream!).toMatch(/\bS\b/);
    expect(ballInkStream!).not.toMatch(/\nf(\n|$)/);

    // 2. Paper mode — fountain & pencil still use filled outlines
    for (const preset of ['fountain', 'pencil'] as const) {
      const settings = { ...DEFAULT_WRITER_SETTINGS, penPreset: preset };
      const laid = layoutDocument(SAMPLE_THAI_PARAGRAPH, profile, settings, DEFAULT_HUMANIZER_SETTINGS);
      const bytes = await exportLayoutToVectorPdf(laid, settings);
      expect(bytes.byteLength).toBeLessThan(1_048_576);
      const doc = await PDFDocument.load(bytes);
      const streams = await decodePageStreams(doc, 0);
      const fillInkStream = streams.find((s) => s.includes(' rg') && /\nf(\n|$)/.test(s));
      expect(fillInkStream).toBeDefined();
      if (preset === 'pencil') {
        const res = doc.getPage(0).node.Resources();
        expect(res?.lookup(PDFName.of('ExtGState'))).toBeDefined();
      }
      console.log(`[TASK-009 PDF size] ${preset}: ${bytes.byteLength} bytes`);
    }
    console.log(`[TASK-009 PDF size] ballpen: ${ballBytes.byteLength} bytes`);

    // 3. Overlay mode — ballpen emits 1 J, 1 j, S
    const wsBytes = await generateSampleWorksheetPdf();
    const overlayBytes = await exportOverlayToVectorPdf(
      wsBytes,
      [
        {
          id: 'ov-ball',
          pageIndex: 0,
          xPt: 60,
          yPt: 150,
          widthPt: 460,
          heightPt: 120,
          text: 'ป ส น ท ต ด ง ก ม อ',
          fontSize: 16,
          lineHeight: 28,
          inkColor: '#1A3C8B',
          penWidth: 1.15,
          penPreset: 'ballpen',
        },
      ],
      profile,
      DEFAULT_HUMANIZER_SETTINGS
    );
    const ovDoc = await PDFDocument.load(overlayBytes);
    const ovStreams = await decodePageStreams(ovDoc, 0);
    expect(ovStreams.some((s) => s.includes('1 J') && s.includes('1 j') && /\bS\b/.test(s))).toBe(true);
  });

  it('AC-2: defaults baselineDrift=8 and marginDrift=8, and produces straight baselines (<= 0.01 pt) when set to 0', () => {
    expect(DEFAULT_HUMANIZER_SETTINGS.baselineDrift).toBe(8);
    expect(DEFAULT_HUMANIZER_SETTINGS.marginDrift).toBe(8);

    const profile = createSampleProfile();
    const straight = layoutDocument(
      'ทดสอบการวางตัวอักษรให้ตรงบรรทัดเป๊ะสำหรับ GoodNotes\nบรรทัดที่สองต้องตรงกันทุกตัว',
      profile,
      { ...DEFAULT_WRITER_SETTINGS, lineHeight: 32 },
      { ...DEFAULT_HUMANIZER_SETTINGS, baselineDrift: 0, marginDrift: 0 }
    );

    const lines = straight.pages[0].lines;
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      const baseGlyphs = line.glyphs.filter((g) => g.role === 'base');
      expect(baseGlyphs.length).toBeGreaterThan(3);
      for (const g of baseGlyphs) {
        expect(Math.abs(g.baselineYPt - line.baselineYPt)).toBeLessThanOrEqual(0.01);
      }
    }
    // Vertical line spacing between lines must remain exact
    expect(Math.abs(lines[1].baselineYPt - lines[0].baselineYPt - 32)).toBeLessThanOrEqual(0.01);

    // Ink bounds for ballpen include centerline + strokeWidth
    const bounds = computeInkBoundsPt(straight.pages[0], 0);
    expect(bounds).not.toBeNull();
    expect(bounds!.height).toBeGreaterThan(32);
  });

  it('AC-2 UI: StudioWriter exposes ตรงบรรทัดเป๊ะ toggle and GoodNotes line-spacing presets', () => {
    const profile = createSampleProfile();
    render(
      React.createElement(StudioWriter, {
        profile,
        onJumpToTrainChar: () => {},
      })
    );

    const straightBtn = screen.getByTestId('toggle-straight-lines-btn');
    expect(straightBtn.textContent).toContain('ตรงบรรทัดเป๊ะ');
    expect(straightBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(straightBtn);
    expect(straightBtn.getAttribute('aria-pressed')).toBe('true');

    const marginSlider = screen.getByTestId('slider-margin-drift') as HTMLInputElement;
    expect(marginSlider.value).toBe('0');

    // Toggle back to default 8%
    fireEvent.click(straightBtn);
    expect(straightBtn.getAttribute('aria-pressed')).toBe('false');
    expect(marginSlider.value).toBe('8');

    // Line-spacing preset
    const preset32 = screen.getByTestId('line-spacing-preset-32');
    fireEvent.click(preset32);
    expect(preset32.getAttribute('aria-pressed')).toBe('true');
  });
});
