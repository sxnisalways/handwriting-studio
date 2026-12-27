import { describe, expect, it } from 'vitest';
import { SAMPLE_THAI_PARAGRAPH } from '../src/data/characterPacks';
import { layoutDocument } from '../src/engine/layoutEngine';
import { exportLayoutToVectorPdf } from '../src/engine/pdfExporter';
import { createSampleProfile } from '../src/engine/sampleStrokes';
import {
  COLLINEAR_TOLERANCE,
  MIN_OUTLINE_POINT_DISTANCE,
  getSvgPathFromStroke,
  renderStrokeOutline,
} from '../src/engine/strokeUtils';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  DEFAULT_WRITER_SETTINGS,
  getPenPresetConfig,
  type PenPreset,
  type StrokePoint,
} from '../src/types/handwriting';

function outlineBounds(outline: number[][]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of outline) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function polygonArea(outline: number[][]): number {
  let area = 0;
  for (let i = 0; i < outline.length; i++) {
    const [x1, y1] = outline[i];
    const [x2, y2] = outline[(i + 1) % outline.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) * 0.5;
}

describe('strokeUtils — TASK-004 constant pressure normalization & loop-safe decimation', () => {
  it('configures ballpen with uniform thinning = 0 and loop-safe decimation constants', () => {
    const ballpen = getPenPresetConfig('ballpen');
    expect(ballpen.thinning).toBe(0);
    expect(ballpen.simulatePressure).toBe(false);
    expect(MIN_OUTLINE_POINT_DISTANCE).toBeLessThanOrEqual(0.2);
    expect(COLLINEAR_TOLERANCE).toBeLessThanOrEqual(0.05);
  });

  it('AC-1: normalizes constant 0.12 stylus pressure to match 0.5 within ±2% for ballpen and pencil without mutating input', () => {
    const baseCoords: [number, number][] = [
      [10, 20],
      [14, 16],
      [20, 14],
      [28, 16],
      [34, 22],
      [38, 30],
      [38, 40],
    ];
    const flatLow: StrokePoint[] = baseCoords.map(([x, y]) => [x, y, 0.12]);
    const flatMid: StrokePoint[] = baseCoords.map(([x, y]) => [x, y, 0.5]);
    const snapshot = JSON.parse(JSON.stringify(flatLow));

    for (const preset of ['ballpen', 'pencil'] as PenPreset[]) {
      const lowOutline = renderStrokeOutline(flatLow, 2.2, preset);
      const midOutline = renderStrokeOutline(flatMid, 2.2, preset);

      expect(lowOutline.length).toBeGreaterThan(6);
      const lowBounds = outlineBounds(lowOutline);
      const midBounds = outlineBounds(midOutline);

      const widthRatio = lowBounds.width / midBounds.width;
      const heightRatio = lowBounds.height / midBounds.height;
      expect(widthRatio).toBeGreaterThanOrEqual(0.98);
      expect(widthRatio).toBeLessThanOrEqual(1.02);
      expect(heightRatio).toBeGreaterThanOrEqual(0.98);
      expect(heightRatio).toBeLessThanOrEqual(1.02);

      // Single-point dot stroke should also stay normalized
      const lowDot: StrokePoint[] = [[15, 15, 0.12]];
      const midDot: StrokePoint[] = [[15, 15, 0.5]];
      const lowDotBounds = outlineBounds(renderStrokeOutline(lowDot, 2.2, preset));
      const midDotBounds = outlineBounds(renderStrokeOutline(midDot, 2.2, preset));
      expect(lowDotBounds.width / midDotBounds.width).toBeGreaterThanOrEqual(0.98);
      expect(lowDotBounds.width / midDotBounds.width).toBeLessThanOrEqual(1.02);
    }

    // Input array must never be mutated
    expect(flatLow).toEqual(snapshot);
  });

  it('AC-1: preserves variable pressure response for pencil when pressure range >= 0.05', () => {
    const baseCoords: [number, number][] = [
      [0, 0],
      [10, 0],
      [20, 0],
      [30, 0],
      [40, 0],
    ];
    const lightStroke: StrokePoint[] = baseCoords.map(([x, y], i) => [x, y, 0.15 + i * 0.02]);
    const heavyStroke: StrokePoint[] = baseCoords.map(([x, y], i) => [x, y, 0.75 + i * 0.05]);
    const lightArea = polygonArea(renderStrokeOutline(lightStroke, 4.0, 'pencil'));
    const heavyArea = polygonArea(renderStrokeOutline(heavyStroke, 4.0, 'pencil'));
    expect(heavyArea).toBeGreaterThan(lightArea * 1.1);
  });

  it('AC-2: renders tight Thai loop glyph continuously without empty or collapsed paths across all presets', () => {
    // Tight loop modeled on Thai ป/น/อ head loop with ascending stem
    const tightLoop: StrokePoint[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      tightLoop.push([
        10 + Math.cos(a) * 1.8,
        12 + Math.sin(a) * 1.8,
        0.12,
      ]);
    }
    tightLoop.push([11.8, 18, 0.12], [11.8, 24, 0.12], [17.5, 24, 0.12], [17.5, 6, 0.12]);

    const strokeSize = 1.15;
    for (const preset of ['ballpen', 'fountain', 'pencil'] as PenPreset[]) {
      const outline = renderStrokeOutline(tightLoop, strokeSize, preset);
      expect(outline.length).toBeGreaterThan(10);

      const bounds = outlineBounds(outline);
      expect(bounds.width).toBeGreaterThan(strokeSize * 3);
      expect(bounds.height).toBeGreaterThan(strokeSize * 5);
      expect(polygonArea(outline)).toBeGreaterThan(15);

      const pathDefault = getSvgPathFromStroke(outline);
      const pathAdaptive = getSvgPathFromStroke(outline, strokeSize);
      for (const path of [pathDefault, pathAdaptive]) {
        expect(path.startsWith('M')).toBe(true);
        expect(path.endsWith('Z')).toBe(true);
        const qCount = (path.match(/Q/g) ?? []).length;
        expect(qCount).toBeGreaterThan(12);
      }
    }
  });

  it('AC-3: keeps 2-page Thai sample Vector PDF under 1.0 MB (1,048,576 bytes) for all 3 pen presets', async () => {
    const profile = createSampleProfile();
    const presets: PenPreset[] = ['ballpen', 'fountain', 'pencil'];

    for (const penPreset of presets) {
      const settings = { ...DEFAULT_WRITER_SETTINGS, penPreset };
      const layout = layoutDocument(
        SAMPLE_THAI_PARAGRAPH,
        profile,
        settings,
        DEFAULT_HUMANIZER_SETTINGS
      );
      expect(layout.pageCount).toBeGreaterThanOrEqual(2);
      expect(layout.missingChars).toHaveLength(0);

      const pdfBytes = await exportLayoutToVectorPdf(layout, settings);
      expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');
      expect(pdfBytes.byteLength).toBeLessThan(1_048_576);
    }
  });
});
