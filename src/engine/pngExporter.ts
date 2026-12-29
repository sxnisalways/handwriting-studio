import { getPenPresetConfig, type WriterSettings } from '../types/handwriting';
import { A4_HEIGHT_PT, A4_WIDTH_PT, type LayoutPage } from './layoutEngine';
import { drawHeadingUnderlineOnCanvas } from './paperRenderer';

export const DEFAULT_PNG_EXPORT_SCALE = 4;
export const MAX_PNG_CANVAS_DIM = 4096;
export const MAX_PNG_CANVAS_PIXELS = 16_000_000;
export const DEFAULT_PNG_CROP_PADDING_PX_AT_4X = 16;

export interface InkBoundsPt {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface TransparentPngOptions {
  scale?: number;
  cropToInk?: boolean;
  paddingPxAt4x?: number;
  maxDim?: number;
  maxPixels?: number;
}

const SVG_CMD_RE = /([MLQZ])([^MLQZ]*)/g;
const NUM_RE = /-?\d*\.?\d+/g;

/**
 * Calculates a safe canvas scale factor so iPad Safari never produces a blank canvas
 * by exceeding either edge limit (4096 px) or total pixel budget (16M px).
 */
export function computeSafePngScale(
  widthPt: number,
  heightPt: number,
  requestedScale: number = DEFAULT_PNG_EXPORT_SCALE,
  maxDim: number = MAX_PNG_CANVAS_DIM,
  maxPixels: number = MAX_PNG_CANVAS_PIXELS
): number {
  const safeW = Math.max(1, widthPt);
  const safeH = Math.max(1, heightPt);
  let scale = Math.max(0.25, requestedScale);

  const dimScale = Math.min(maxDim / safeW, maxDim / safeH);
  if (scale > dimScale) {
    scale = dimScale;
  }

  const pixelScale = Math.sqrt(maxPixels / (safeW * safeH));
  if (scale > pixelScale) {
    scale = pixelScale;
  }

  return Math.max(0.25, scale);
}

/**
 * Calculates the tight bounding box of all drawn ink (glyph SVG paths/centerlines and heading underlines)
 * in page point coordinates, expanded by optional padding in points.
 */
export function computeInkBoundsPt(page: LayoutPage, paddingPt: number = 0): InkBoundsPt | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includePoint = (x: number, y: number, radiusPt = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - radiusPt < minX) minX = x - radiusPt;
    if (y - radiusPt < minY) minY = y - radiusPt;
    if (x + radiusPt > maxX) maxX = x + radiusPt;
    if (y + radiusPt > maxY) maxY = y + radiusPt;
  };

  for (const line of page.lines) {
    for (const glyph of line.glyphs) {
      const useCenterline =
        glyph.centerlinePaths && glyph.centerlinePaths.length > 0 && glyph.strokeWidth;
      const pathsToScan = useCenterline ? glyph.centerlinePaths! : glyph.svgPaths;
      const halfStrokePt = useCenterline ? (glyph.strokeWidth ?? 1) * 0.5 : 0;
      for (const pathStr of pathsToScan) {
        if (!pathStr) continue;
        SVG_CMD_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = SVG_CMD_RE.exec(pathStr)) !== null) {
          const cmd = match[1];
          if (cmd === 'Z') continue;
          const nums = match[2].match(NUM_RE);
          if (!nums) continue;
          for (let i = 0; i + 1 < nums.length; i += 2) {
            includePoint(parseFloat(nums[i]), parseFloat(nums[i + 1]), halfStrokePt);
          }
        }
      }
    }

    if (line.underline) {
      const halfThick = Math.max(0.5, line.underline.thicknessPt * 0.5) + 0.75;
      if (line.underline.points && line.underline.points.length >= 2) {
        for (const pt of line.underline.points) {
          includePoint(pt.xPt, pt.yPt, halfThick);
        }
      } else {
        includePoint(line.underline.startXPt, line.underline.yPt - halfThick);
        includePoint(line.underline.endXPt, line.underline.yPt + halfThick);
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return null;
  }

  const pad = Math.max(0, paddingPt);
  const pMinX = minX - pad;
  const pMinY = minY - pad;
  const pMaxX = maxX + pad;
  const pMaxY = maxY + pad;

  return {
    minX: pMinX,
    minY: pMinY,
    maxX: pMaxX,
    maxY: pMaxY,
    width: Math.max(1, pMaxX - pMinX),
    height: Math.max(1, pMaxY - pMinY),
  };
}

/**
 * Renders ONLY handwritten glyph outlines and red heading underlines onto an offscreen
 * HTML5 canvas with a 100% transparent background (no paper fill, ruled lines, margin lines,
 * or page number). Tightly crops to the drawn ink bounds with 16 px padding at 4x scale.
 */
export async function renderLayoutPageToTransparentPngBlob(
  page: LayoutPage,
  writerSettings: WriterSettings,
  scaleOrOptions: number | TransparentPngOptions = DEFAULT_PNG_EXPORT_SCALE
): Promise<Blob> {
  const opts: TransparentPngOptions =
    typeof scaleOrOptions === 'number' ? { scale: scaleOrOptions } : scaleOrOptions;

  const requestedScale = opts.scale ?? DEFAULT_PNG_EXPORT_SCALE;
  const cropToInk = opts.cropToInk ?? true;
  const paddingPxAt4x = opts.paddingPxAt4x ?? DEFAULT_PNG_CROP_PADDING_PX_AT_4X;
  const maxDim = opts.maxDim ?? MAX_PNG_CANVAS_DIM;
  const maxPixels = opts.maxPixels ?? MAX_PNG_CANVAS_PIXELS;

  const pageWidthPt = page.widthPt || A4_WIDTH_PT;
  const pageHeightPt = page.heightPt || A4_HEIGHT_PT;
  // Padding of 16 px at 4x scale corresponds to 4 pt in page coordinates (16 * scale / 4 px)
  const paddingPt = paddingPxAt4x / 4;

  const cropBounds = cropToInk ? computeInkBoundsPt(page, paddingPt) : null;
  const targetWidthPt = cropBounds ? cropBounds.width : pageWidthPt;
  const targetHeightPt = cropBounds ? cropBounds.height : pageHeightPt;
  const offsetXPt = cropBounds ? cropBounds.minX : 0;
  const offsetYPt = cropBounds ? cropBounds.minY : 0;

  const effScale = computeSafePngScale(
    targetWidthPt,
    targetHeightPt,
    requestedScale,
    maxDim,
    maxPixels
  );

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.min(maxDim, Math.round(targetWidthPt * effScale)));
  canvas.height = Math.max(1, Math.min(maxDim, Math.round(targetHeightPt * effScale)));

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for PNG export.');
  }

  // Keep canvas 100% transparent — never fill a background rect
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(effScale, 0, 0, effScale, -offsetXPt * effScale, -offsetYPt * effScale);

  const inkColor = writerSettings.inkColor;
  const presetConfig = getPenPresetConfig(writerSettings.penPreset);
  const inkOpacity = presetConfig.opacity;
  const isBallpen = presetConfig.id === 'ballpen';

  for (const line of page.lines) {
    for (const glyph of line.glyphs) {
      ctx.save();
      const color = glyph.isFallback ? '#94A3B8' : inkColor;
      ctx.globalAlpha = glyph.isFallback ? 0.36 : inkOpacity;
      if (isBallpen && glyph.centerlinePaths && glyph.centerlinePaths.length > 0 && glyph.strokeWidth) {
        ctx.strokeStyle = color;
        ctx.lineWidth = glyph.strokeWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const svgPath of glyph.centerlinePaths) {
          if (svgPath && typeof Path2D !== 'undefined') {
            ctx.stroke(new Path2D(svgPath));
          }
        }
      } else {
        ctx.fillStyle = color;
        for (const svgPath of glyph.svgPaths) {
          if (svgPath && typeof Path2D !== 'undefined') {
            ctx.fill(new Path2D(svgPath));
          }
        }
      }
      ctx.restore();
    }
    if (line.underline) {
      drawHeadingUnderlineOnCanvas(ctx, line.underline);
    }
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to encode transparent PNG blob.'));
        }
      },
      'image/png'
    );
  });
}

/**
 * Splits multi-paragraph document text by blank lines so each section can be exported
 * as a standalone movable, resizable GoodNotes sticker block.
 */
export function splitTextIntoBlocks(text: string): string[] {
  if (!text) return [];
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

/**
 * Copies a PNG Blob directly to the system clipboard (supports 1-tap Paste inside GoodNotes
 * on iPad Safari & desktop browsers). Returns 'fallback' gracefully when unsupported/blocked.
 */
export async function copyPngBlobToClipboard(blob: Blob): Promise<'copied' | 'fallback'> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return 'fallback';
  }

  try {
    const item = new ClipboardItem({ 'image/png': blob });
    await navigator.clipboard.write([item]);
    return 'copied';
  } catch {
    return 'fallback';
  }
}

/**
 * Shares a PNG Blob via the Web Share API when supported (iPadOS), otherwise triggers
 * a standard <a download> file download.
 */
export async function shareOrDownloadPng(blob: Blob, filename: string): Promise<void> {
  if (typeof navigator !== 'undefined' && typeof File !== 'undefined') {
    const file = new File([blob], filename, { type: 'image/png' });
    const canShareFiles =
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] });

    if (canShareFiles) {
      try {
        await navigator.share({
          files: [file],
          title: filename,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
