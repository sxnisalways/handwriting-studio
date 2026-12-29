import {
  DEEP_DESCENDER_CONSONANTS,
  LOWER_VOWELS,
  NIKHAHIT,
  SARA_AA,
  SARA_AM,
  TALL_ASCENDER_CONSONANTS,
  THAI_CONSONANTS,
  TONE_AND_TOP_MARKS,
  UPPER_VOWELS,
} from '../data/characterPacks';
import type { StrokeBounds } from '../types/handwriting';

export const TALL_ASCENDER_LEFT_SHIFT_RATIO = 0.15;
export const DEEP_DESCENDER_LOWER_VOWEL_DROP_RATIO = 0.14;
export const UPPER_VOWEL_BASE_GAP = 0.06;
export const TONE_BASE_GAP = 0.09;
export const TONE_STACK_GAP = 0.06;
export const LOWER_VOWEL_BASE_GAP = 0.08;

export const THAI_LEADING_VOWELS = new Set(['เ', 'แ', 'โ', 'ใ', 'ไ']);
const THAI_CONSONANTS_SET = new Set(THAI_CONSONANTS);
export const OPENING_KERNING_CHARS = new Set(['(', '"']);
export const CLOSING_PUNCT_KERNING_CHARS = new Set(['.', ',', '!', '?', ')']);

/**
 * Scrubs invisible Unicode characters and stray control characters that would
 * otherwise render as tofu boxes (▯) when text is pasted from web/chat sources.
 * Preserves \n, \t, Thai/English text, punctuation, and printable symbols.
 */
export function sanitizeInputText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[\u200B\u200C\u200D\u2060\uFEFF\u00AD\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u0080-\u009F]/g, '');
}

/**
 * Optical kerning adjustment in x-height units (negative tightens visual gap).
 * - After Thai leading vowels (เ แ โ ใ ไ) before consonants
 * - After opening brackets/quotes ( ( " )
 * - Before narrow closing punctuation ( . , ! ? ) )
 */
export function getOpticalKerning(
  prevBase: string,
  nextBase: string,
  enabled = true
): number {
  if (!enabled || !prevBase || !nextBase) return 0;
  if (prevBase === ' ' || prevBase === '\t' || prevBase === '\n') return 0;
  if (nextBase === ' ' || nextBase === '\t' || nextBase === '\n') return 0;

  if (THAI_LEADING_VOWELS.has(prevBase) && THAI_CONSONANTS_SET.has(nextBase)) {
    return -0.045;
  }
  if (OPENING_KERNING_CHARS.has(prevBase)) {
    return -0.035;
  }
  if (CLOSING_PUNCT_KERNING_CHARS.has(nextBase)) {
    return -0.03;
  }
  return 0;
}

export interface GlyphMetrics {
  bounds: StrokeBounds;
  advanceWidth: number;
}

export interface ThaiCluster {
  raw: string;
  base: string;
  lowerVowel?: string;
  upperVowel?: string;
  toneMark?: string;
  followingVowel?: string;
  fromSaraAm: boolean;
  extraMarks: string[];
}

export interface MarkPlacement {
  char: string;
  dx: number; // offset in x-height units relative to cluster origin x
  dy: number; // offset in x-height units relative to baseline (y down)
  role: 'lower' | 'upper' | 'tone' | 'following' | 'extra';
  anchorShiftX: number;
  droppedByDescender: boolean;
  liftedAboveUpperVowel: boolean;
}

export interface ShapedCluster {
  cluster: ThaiCluster;
  baseOffsetX: number;
  baseOffsetY: number;
  marks: MarkPlacement[];
  advanceWidth: number;
  tallAscenderShiftApplied: boolean;
  deepDescenderDropApplied: boolean;
  toneStackedAboveUpper: boolean;
}

export function clusterThaiText(text: string): ThaiCluster[] {
  const clusters: ThaiCluster[] = [];
  const chars = Array.from(text);

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];

    // Standalone combining mark with no preceding cluster
    if (LOWER_VOWELS.has(ch) || UPPER_VOWELS.has(ch) || TONE_AND_TOP_MARKS.has(ch)) {
      const current = clusters[clusters.length - 1];
      if (current && current.base !== '\n' && current.base !== ' ') {
        if (LOWER_VOWELS.has(ch) && !current.lowerVowel) {
          current.lowerVowel = ch;
        } else if (UPPER_VOWELS.has(ch) && !current.upperVowel) {
          current.upperVowel = ch;
        } else if (TONE_AND_TOP_MARKS.has(ch) && !current.toneMark) {
          current.toneMark = ch;
        } else {
          current.extraMarks.push(ch);
        }
        current.raw += ch;
      } else {
        clusters.push({
          raw: ch,
          base: ch,
          fromSaraAm: false,
          extraMarks: [],
        });
      }
      i += 1;
      continue;
    }

    if (ch === SARA_AM) {
      const current = clusters[clusters.length - 1];
      if (current && current.base !== '\n' && current.base !== ' ' && !current.followingVowel) {
        current.upperVowel = NIKHAHIT;
        current.followingVowel = SARA_AA;
        current.fromSaraAm = true;
        current.raw += ch;
      } else {
        clusters.push({
          raw: ch,
          base: ch,
          fromSaraAm: false,
          extraMarks: [],
        });
      }
      i += 1;
      continue;
    }

    const cluster: ThaiCluster = {
      raw: ch,
      base: ch,
      fromSaraAm: false,
      extraMarks: [],
    };
    i += 1;

    while (i < chars.length) {
      const next = chars[i];
      if (LOWER_VOWELS.has(next)) {
        if (!cluster.lowerVowel) {
          cluster.lowerVowel = next;
        } else {
          cluster.extraMarks.push(next);
        }
        cluster.raw += next;
        i += 1;
      } else if (UPPER_VOWELS.has(next)) {
        if (!cluster.upperVowel) {
          cluster.upperVowel = next;
        } else {
          cluster.extraMarks.push(next);
        }
        cluster.raw += next;
        i += 1;
      } else if (TONE_AND_TOP_MARKS.has(next)) {
        if (!cluster.toneMark) {
          cluster.toneMark = next;
        } else {
          cluster.extraMarks.push(next);
        }
        cluster.raw += next;
        i += 1;
      } else if (next === SARA_AM) {
        cluster.upperVowel = NIKHAHIT;
        cluster.followingVowel = SARA_AA;
        cluster.fromSaraAm = true;
        cluster.raw += next;
        i += 1;
        break;
      } else {
        break;
      }
    }

    clusters.push(cluster);
  }

  return clusters;
}

export function shapeCluster(
  cluster: ThaiCluster,
  getMetrics: (char: string) => GlyphMetrics,
  toneHeightOffsetRatio = 0
): ShapedCluster {
  const baseMetrics = getMetrics(cluster.base);
  const baseWidth = Math.max(0.32, baseMetrics.bounds.width);
  const isTallAscender = TALL_ASCENDER_CONSONANTS.has(cluster.base);
  const isDeepDescender = DEEP_DESCENDER_CONSONANTS.has(cluster.base);

  const tallShiftX = isTallAscender ? -TALL_ASCENDER_LEFT_SHIFT_RATIO * baseWidth : 0;
  const marks: MarkPlacement[] = [];

  // Visual horizontal anchor over the consonant body (shifted left slightly on tall-ascender consonants)
  const centerX = baseMetrics.bounds.minX + baseWidth * 0.5 + tallShiftX;

  let tallAscenderShiftApplied = false;
  let deepDescenderDropApplied = false;
  let toneStackedAboveUpper = false;

  // 1. Lower vowel (ุ ู)
  if (cluster.lowerVowel) {
    const lm = getMetrics(cluster.lowerVowel);
    const dx = centerX - (lm.bounds.minX + lm.bounds.width * 0.5) - (isTallAscender ? tallShiftX * 0.5 : 0);
    // Natural placement sits below baseline with LOWER_VOWEL_BASE_GAP
    const naturalTargetTop = Math.max(LOWER_VOWEL_BASE_GAP, 0.08);
    let targetTop = naturalTargetTop;
    if (isDeepDescender) {
      const descenderClearance = Math.max(
        naturalTargetTop + DEEP_DESCENDER_LOWER_VOWEL_DROP_RATIO,
        baseMetrics.bounds.maxY + 0.04
      );
      targetTop = descenderClearance;
      deepDescenderDropApplied = true;
    }
    const dy = targetTop - lm.bounds.minY;
    marks.push({
      char: cluster.lowerVowel,
      dx: Number(dx.toFixed(4)),
      dy: Number(dy.toFixed(4)),
      role: 'lower',
      anchorShiftX: 0,
      droppedByDescender: deepDescenderDropApplied,
      liftedAboveUpperVowel: false,
    });
  }

  // Track placed top edge for upper marks
  let upperPlacedTopY: number | null = null;
  const baseUpperBodyTop = -1.0;

  // 2. Upper vowel / Nikhahit (ิ ี ึ ื ั ็ ํ)
  if (cluster.upperVowel) {
    const um = getMetrics(cluster.upperVowel);
    const dx = centerX - (um.bounds.minX + um.bounds.width * 0.5);
    const upperToneOffset = cluster.upperVowel === '็' ? toneHeightOffsetRatio : 0;
    const targetBottom = baseUpperBodyTop - UPPER_VOWEL_BASE_GAP - upperToneOffset;
    const dy = targetBottom - um.bounds.maxY;
    upperPlacedTopY = um.bounds.minY + dy;

    if (isTallAscender) {
      tallAscenderShiftApplied = true;
    }

    marks.push({
      char: cluster.upperVowel,
      dx: Number(dx.toFixed(4)),
      dy: Number(dy.toFixed(4)),
      role: 'upper',
      anchorShiftX: Number(tallShiftX.toFixed(4)),
      droppedByDescender: false,
      liftedAboveUpperVowel: false,
    });
  }

  // 3. Tone mark / Thanthakhat (่ ้ ๊ ๋ ์)
  if (cluster.toneMark) {
    const tm = getMetrics(cluster.toneMark);
    const dx = centerX - (tm.bounds.minX + tm.bounds.width * 0.5);
    let targetBottom: number;
    if (upperPlacedTopY !== null) {
      targetBottom = upperPlacedTopY - TONE_STACK_GAP - toneHeightOffsetRatio;
      toneStackedAboveUpper = true;
    } else {
      targetBottom = baseUpperBodyTop - TONE_BASE_GAP - toneHeightOffsetRatio;
    }
    const dy = targetBottom - tm.bounds.maxY;
    upperPlacedTopY = tm.bounds.minY + dy;

    if (isTallAscender) {
      tallAscenderShiftApplied = true;
    }

    marks.push({
      char: cluster.toneMark,
      dx: Number(dx.toFixed(4)),
      dy: Number(dy.toFixed(4)),
      role: 'tone',
      anchorShiftX: Number(tallShiftX.toFixed(4)),
      droppedByDescender: false,
      liftedAboveUpperVowel: toneStackedAboveUpper,
    });
  }

  // 4. Extra stacked marks (rare edge cases)
  for (const extra of cluster.extraMarks) {
    const em = getMetrics(extra);
    const dx = centerX - (em.bounds.minX + em.bounds.width * 0.5);
    const applyExtraToneOffset =
      !cluster.toneMark &&
      cluster.upperVowel !== '็' &&
      (TONE_AND_TOP_MARKS.has(extra) || extra === '็')
        ? toneHeightOffsetRatio
        : 0;
    const targetBottom = (upperPlacedTopY ?? baseUpperBodyTop) - TONE_STACK_GAP - applyExtraToneOffset;
    const dy = targetBottom - em.bounds.maxY;
    upperPlacedTopY = em.bounds.minY + dy;
    marks.push({
      char: extra,
      dx: Number(dx.toFixed(4)),
      dy: Number(dy.toFixed(4)),
      role: 'extra',
      anchorShiftX: Number(tallShiftX.toFixed(4)),
      droppedByDescender: false,
      liftedAboveUpperVowel: true,
    });
  }

  // 5. Following Sara Aa from Sara Am decomposition
  let totalAdvance = baseMetrics.advanceWidth;
  if (cluster.followingVowel) {
    const fm = getMetrics(cluster.followingVowel);
    const dx = baseMetrics.advanceWidth - 0.02;
    marks.push({
      char: cluster.followingVowel,
      dx: Number(dx.toFixed(4)),
      dy: 0,
      role: 'following',
      anchorShiftX: 0,
      droppedByDescender: false,
      liftedAboveUpperVowel: false,
    });
    totalAdvance = dx + fm.advanceWidth;
  }

  return {
    cluster,
    baseOffsetX: 0,
    baseOffsetY: 0,
    marks,
    advanceWidth: Number(totalAdvance.toFixed(4)),
    tallAscenderShiftApplied,
    deepDescenderDropApplied,
    toneStackedAboveUpper,
  };
}

export function segmentThaiWords(text: string): string[] {
  if (!text) return [];

  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
    const segments: string[] = [];
    for (const part of segmenter.segment(text)) {
      segments.push(part.segment);
    }
    return segments;
  }

  // Safe fallback when Intl.Segmenter is unavailable
  return text.match(/\s+|[^\s]+/g) ?? [text];
}

export interface WrapParagraphOptions {
  naturalWrap?: boolean;
  lineMaxWidthFn?: (lineIndex: number) => number;
  minBreakGapPt?: number;
  maxSqueezeRatio?: number;
  xHeightPt?: number;
}

export interface WrappedLineClusters {
  clusters: ThaiCluster[];
  clusterOffsets: Array<{ start: number; end: number }>;
  advanceScale: number; // clamped to [maxSqueezeRatio, 1.0]
  sourceStart: number;
  sourceEnd: number;
  maxWidthXHeight: number;
}

function measureClusterSequence(
  clusters: ThaiCluster[],
  measureCluster: (cluster: ThaiCluster) => number,
  getKerning?: (prev: ThaiCluster, next: ThaiCluster) => number
): { widths: number[]; totalWidth: number } {
  const widths = clusters.map((cluster, idx) => {
    const baseW = measureCluster(cluster);
    if (getKerning && idx < clusters.length - 1) {
      return Math.max(0.05, baseW + getKerning(cluster, clusters[idx + 1]));
    }
    return baseW;
  });
  const totalWidth = widths.reduce((sum, w) => sum + w, 0);
  return { widths, totalWidth };
}

export function wrapParagraphClustersWithMeta(
  paragraph: string,
  maxWidthXHeight: number,
  measureCluster: (cluster: ThaiCluster) => number,
  getKerning?: (prev: ThaiCluster, next: ThaiCluster) => number,
  options?: WrapParagraphOptions
): WrappedLineClusters[] {
  if (!paragraph) {
    const safeMaxWidth = Math.max(2, options?.lineMaxWidthFn ? options.lineMaxWidthFn(0) : maxWidthXHeight);
    return [
      {
        clusters: [],
        clusterOffsets: [],
        advanceScale: 1,
        sourceStart: 0,
        sourceEnd: 0,
        maxWidthXHeight: safeMaxWidth,
      },
    ];
  }

  const naturalWrap = options?.naturalWrap ?? false;
  const maxSqueezeRatio = Math.max(0.85, Math.min(1, options?.maxSqueezeRatio ?? 0.94));
  const minBreakGapPt = options?.minBreakGapPt ?? 28;
  const xHeightPt = Math.max(1, options?.xHeightPt ?? 10.8);
  const minBreakGapXHeight = minBreakGapPt / xHeightPt;

  const getLineMaxWidth = (lineIndex: number) =>
    Math.max(2, options?.lineMaxWidthFn ? options.lineMaxWidthFn(lineIndex) : maxWidthXHeight);

  const words = segmentThaiWords(paragraph);
  const lines: WrappedLineClusters[] = [];
  let currentLine: ThaiCluster[] = [];
  let currentOffsets: Array<{ start: number; end: number }> = [];
  let currentWidth = 0;
  let currentAdvanceScale = 1;
  let cursorOffset = 0;

  const flushLine = () => {
    while (currentLine.length > 0 && /^\s+$/.test(currentLine[currentLine.length - 1].raw)) {
      currentLine.pop();
      currentOffsets.pop();
    }
    const lineMaxWidth = getLineMaxWidth(lines.length);
    const sourceStart = currentOffsets.length > 0 ? currentOffsets[0].start : cursorOffset;
    const sourceEnd =
      currentOffsets.length > 0 ? currentOffsets[currentOffsets.length - 1].end : sourceStart;
    lines.push({
      clusters: currentLine,
      clusterOffsets: currentOffsets,
      advanceScale: Math.max(maxSqueezeRatio, Math.min(1, Number(currentAdvanceScale.toFixed(4)))),
      sourceStart,
      sourceEnd,
      maxWidthXHeight: lineMaxWidth,
    });
    currentLine = [];
    currentOffsets = [];
    currentWidth = 0;
    currentAdvanceScale = 1;
  };

  for (const word of words) {
    const isWhitespace = /^\s+$/.test(word);
    const wordClusters = clusterThaiText(word);
    const wordOffsets: Array<{ start: number; end: number }> = [];
    let localOff = cursorOffset;
    for (const c of wordClusters) {
      wordOffsets.push({ start: localOff, end: localOff + c.raw.length });
      localOff += c.raw.length;
    }
    cursorOffset = localOff;

    // Queue allows grapheme-cluster-safe split tails to flow onto the next line seamlessly
    let pendingClusters = wordClusters;
    let pendingOffsets = wordOffsets;

    while (pendingClusters.length > 0) {
      const lineMaxWidth = getLineMaxWidth(lines.length);
      const { widths: clusterWidths, totalWidth: wordWidth } = measureClusterSequence(
        pendingClusters,
        measureCluster,
        getKerning
      );
      const joinKern =
        getKerning && currentLine.length > 0 && pendingClusters.length > 0
          ? getKerning(currentLine[currentLine.length - 1], pendingClusters[0])
          : 0;

      // Strip leading whitespace on a fresh wrapped line
      if (currentLine.length === 0 && isWhitespace) {
        break;
      }

      if (currentWidth + joinKern + wordWidth <= lineMaxWidth) {
        currentLine.push(...pendingClusters);
        currentOffsets.push(...pendingOffsets);
        currentWidth += joinKern + wordWidth;
        break;
      }

      // Natural right-edge wrapping: 1) Micro-squeeze fit, 2) Grapheme-cluster-safe break
      if (naturalWrap && !isWhitespace && currentLine.length > 0) {
        const neededTotal = currentWidth + joinKern + wordWidth;
        const ratio = neededTotal > 0 ? lineMaxWidth / neededTotal : 1;

        // 1. Micro-squeeze fit (first try): keep whole word if advance scale stays >= 0.94
        if (ratio >= maxSqueezeRatio && ratio < 1) {
          currentLine.push(...pendingClusters);
          currentOffsets.push(...pendingOffsets);
          currentWidth = neededTotal;
          currentAdvanceScale = Math.max(maxSqueezeRatio, ratio);
          flushLine();
          break;
        }

        // 2. Grapheme-cluster-safe break (second try): split word if trailing gap >= minBreakGapPt and word >= 4 clusters
        const remainingGap = lineMaxWidth - currentWidth;
        if (remainingGap >= minBreakGapXHeight && pendingClusters.length >= 4) {
          let running = currentWidth + joinKern;
          let bestSplitIdx = -1;
          // Ensure at least 2 clusters stay on current line and at least 2 carry over
          for (let i = 0; i <= pendingClusters.length - 3; i++) {
            running += clusterWidths[i];
            const count = i + 1;
            if (running <= lineMaxWidth && count >= 2) {
              bestSplitIdx = count;
            }
          }
          if (bestSplitIdx >= 2 && pendingClusters.length - bestSplitIdx >= 2) {
            currentLine.push(...pendingClusters.slice(0, bestSplitIdx));
            currentOffsets.push(...pendingOffsets.slice(0, bestSplitIdx));
            currentWidth = lineMaxWidth;
            flushLine();
            pendingClusters = pendingClusters.slice(bestSplitIdx);
            pendingOffsets = pendingOffsets.slice(bestSplitIdx);
            continue;
          }
        }
      }

      if (currentLine.length > 0) {
        flushLine();
        if (isWhitespace) {
          break;
        }
        continue;
      }

      // Word fits on a fresh line without breaking mid-word
      if (wordWidth <= lineMaxWidth) {
        currentLine.push(...pendingClusters);
        currentOffsets.push(...pendingOffsets);
        currentWidth = wordWidth;
        break;
      }

      // Emergency fallback: only break within a single word if it is wider than the full line
      for (let i = 0; i < pendingClusters.length; i++) {
        const cluster = pendingClusters[i];
        const offset = pendingOffsets[i];
        const cw = clusterWidths[i];
        const activeMaxWidth = getLineMaxWidth(lines.length);
        if (currentLine.length > 0 && currentWidth + cw > activeMaxWidth) {
          flushLine();
        }
        currentLine.push(cluster);
        currentOffsets.push(offset);
        currentWidth += cw;
      }
      break;
    }
  }

  if (currentLine.length > 0 || lines.length === 0) {
    flushLine();
  }

  return lines;
}

export function wrapParagraphClusters(
  paragraph: string,
  maxWidthXHeight: number,
  measureCluster: (cluster: ThaiCluster) => number,
  getKerning?: (prev: ThaiCluster, next: ThaiCluster) => number,
  options?: WrapParagraphOptions
): ThaiCluster[][] {
  return wrapParagraphClustersWithMeta(
    paragraph,
    maxWidthXHeight,
    measureCluster,
    getKerning,
    options
  ).map((line) => line.clusters);
}
