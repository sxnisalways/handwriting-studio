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

export const SYLLABLE_CLOSING_VOWELS = new Set(['ะ', 'า', 'ิ', 'ี', 'ึ', 'ื', 'ุ', 'ู', 'ำ']);
const FOLLOWING_NO_LINE_START = new Set(['ะ', 'า', 'ำ', 'ๆ']);

/**
 * Scrubs invisible Unicode characters, PUA/replacement/variation-selector glyphs,
 * and stray control characters that would otherwise render as tofu boxes (▯),
 * and normalizes common AI-chat typographic punctuation into trainable pack chars.
 * Preserves \n, \t, Thai/English text, punctuation, and printable symbols.
 */
export function sanitizeInputText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/\u2026/g, '...')
    .replace(/[\u2012\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2022\u25AA\u25AB\u2023\u25E6]/g, '-')
    .replace(
      /[\u200B\u200C\u200D\u2060\uFEFF\u00AD\uE000-\uF8FF\uFE00-\uFE0F\uFFFC\uFFFD\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u0080-\u009F\u{F0000}-\u{10FFFF}]/gu,
      ''
    );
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

const INSEPARABLE_RA_PREV_RE = /[กขคฆตถทธบปผพภสศษห]$/;
const SINGLE_ONSET_LA_PREV_RE = /^[กขคตบปผพสห]$/;

function mergeInseparableThaiSegments(rawSegments: string[]): string[] {
  const merged: string[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    const prev = merged.length > 0 ? merged[merged.length - 1] : '';
    const shouldMergeRa =
      prev.length > 0 &&
      seg.startsWith('ระ') &&
      INSEPARABLE_RA_PREV_RE.test(prev);
    const shouldMergeLa =
      prev.length > 0 &&
      seg.startsWith('ละ') &&
      SINGLE_ONSET_LA_PREV_RE.test(prev);

    if (shouldMergeRa || shouldMergeLa) {
      merged[merged.length - 1] = prev + seg;
    } else {
      merged.push(seg);
    }
  }
  return merged;
}

function clusterHasSyllableClosingVowel(cluster: ThaiCluster): boolean {
  if (SYLLABLE_CLOSING_VOWELS.has(cluster.base)) return true;
  if (cluster.upperVowel && SYLLABLE_CLOSING_VOWELS.has(cluster.upperVowel)) return true;
  if (cluster.lowerVowel && SYLLABLE_CLOSING_VOWELS.has(cluster.lowerVowel)) return true;
  if (cluster.fromSaraAm || cluster.followingVowel === SARA_AA) return true;
  return false;
}

/**
 * Checks whether splitting `clusters` into `[0..splitIdx-1]` and `[splitIdx..]`
 * occurs at a Thai syllable-safe boundary (min 3 clusters per side, never cutting
 * mid-syllable or isolating combining marks / inseparable ร-ล + ะ onsets).
 */
export function isThaiSyllableSafeBoundary(clusters: ThaiCluster[], splitIdx: number): boolean {
  if (clusters.length < 6 || splitIdx < 3 || clusters.length - splitIdx < 3) {
    return false;
  }

  const prev = clusters[splitIdx - 1];
  const next = clusters[splitIdx];
  const afterNext = splitIdx + 1 < clusters.length ? clusters[splitIdx + 1] : undefined;

  // Never start the next line with a lone combining/tone mark or following vowel
  if (
    LOWER_VOWELS.has(next.base) ||
    UPPER_VOWELS.has(next.base) ||
    TONE_AND_TOP_MARKS.has(next.base) ||
    FOLLOWING_NO_LINE_START.has(next.base)
  ) {
    return false;
  }

  // Never split right before an inseparable consonant-vowel ร/ล + ะ onset (e.g. ก|ระ)
  if ((next.base === 'ร' || next.base === 'ล') && afterNext?.base === 'ะ') {
    return false;
  }

  // Rule A: immediately before a Thai leading vowel (เ แ โ ใ ไ)
  if (THAI_LEADING_VOWELS.has(next.base)) {
    return true;
  }

  // Rule B: immediately after a cluster carrying a syllable-closing vowel (ะ า ิ ี ึ ื ุ ู ำ)
  if (clusterHasSyllableClosingVowel(prev)) {
    return true;
  }

  return false;
}

export function segmentThaiWords(text: string): string[] {
  if (!text) return [];

  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
    const segments: string[] = [];
    for (const part of segmenter.segment(text)) {
      segments.push(part.segment);
    }
    return mergeInseparableThaiSegments(segments);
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
  const maxSqueezeRatio = Math.max(0.85, Math.min(1, options?.maxSqueezeRatio ?? 0.90));
  const minBreakGapPt = options?.minBreakGapPt ?? 16;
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

    // Queue allows syllable-safe split tails to flow onto the next line seamlessly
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

      // Natural right-edge wrapping: 1) Micro-squeeze fit, 2) Syllable-safe Thai break
      if (naturalWrap && !isWhitespace && currentLine.length > 0) {
        const neededTotal = currentWidth + joinKern + wordWidth;
        const ratio = neededTotal > 0 ? lineMaxWidth / neededTotal : 1;

        // 1. Micro-squeeze fit (first try): keep whole word if advance scale stays >= maxSqueezeRatio (0.90)
        if (ratio >= maxSqueezeRatio && ratio < 1) {
          currentLine.push(...pendingClusters);
          currentOffsets.push(...pendingOffsets);
          currentWidth = neededTotal;
          currentAdvanceScale = Math.max(maxSqueezeRatio, ratio);
          flushLine();
          break;
        }

        // 2. Syllable-safe Thai break (second try): require trailing gap >= minBreakGapPt and >= 6 clusters (min 3/3)
        const remainingGap = lineMaxWidth - currentWidth;
        if (remainingGap >= minBreakGapXHeight && pendingClusters.length >= 6) {
          let running = currentWidth + joinKern;
          let bestSplitIdx = -1;
          for (let i = 0; i <= pendingClusters.length - 4; i++) {
            running += clusterWidths[i];
            const count = i + 1;
            if (
              running <= lineMaxWidth &&
              count >= 3 &&
              isThaiSyllableSafeBoundary(pendingClusters, count)
            ) {
              bestSplitIdx = count;
            }
          }
          if (bestSplitIdx >= 3 && pendingClusters.length - bestSplitIdx >= 3) {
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

  // Anti-Orphan last-line pull: merge a tiny trailing stub onto the previous line if advanceScale >= 0.88
  if (naturalWrap && lines.length >= 2) {
    const prevLine = lines[lines.length - 2];
    const lastLine = lines[lines.length - 1];
    if (prevLine.clusters.length > 0 && lastLine.clusters.length > 0) {
      const { totalWidth: lastLineWidth } = measureClusterSequence(
        lastLine.clusters,
        measureCluster,
        getKerning
      );
      const lastLineText = lastLine.clusters.map((c) => c.raw).join('').trim();
      const nonSpaceTokens = segmentThaiWords(lastLineText).filter((seg) => !/^\s+$/.test(seg));
      const isTinyWidthStub = lastLineWidth <= lastLine.maxWidthXHeight * 0.2;
      const isShortSingleTokenStub = nonSpaceTokens.length <= 1 && lastLine.clusters.length <= 6;

      if (isTinyWidthStub || isShortSingleTokenStub) {
        const gapText = paragraph.slice(prevLine.sourceEnd, lastLine.sourceStart);
        const bridgeClusters =
          gapText.length > 0 && /^\s+$/.test(gapText) ? clusterThaiText(gapText) : [];
        const bridgeOffsets: Array<{ start: number; end: number }> = [];
        let bridgeOff = prevLine.sourceEnd;
        for (const bc of bridgeClusters) {
          bridgeOffsets.push({ start: bridgeOff, end: bridgeOff + bc.raw.length });
          bridgeOff += bc.raw.length;
        }

        const mergedClusters = [...prevLine.clusters, ...bridgeClusters, ...lastLine.clusters];
        const mergedOffsets = [
          ...prevLine.clusterOffsets,
          ...bridgeOffsets,
          ...lastLine.clusterOffsets,
        ];
        const { totalWidth: mergedWidth } = measureClusterSequence(
          mergedClusters,
          measureCluster,
          getKerning
        );
        const requiredScale = mergedWidth > 0 ? prevLine.maxWidthXHeight / mergedWidth : 1;
        if (requiredScale >= 0.88) {
          prevLine.clusters = mergedClusters;
          prevLine.clusterOffsets = mergedOffsets;
          prevLine.advanceScale = Math.max(0.88, Math.min(1, Number(requiredScale.toFixed(4))));
          prevLine.sourceStart = mergedOffsets[0].start;
          prevLine.sourceEnd = mergedOffsets[mergedOffsets.length - 1].end;
          lines.pop();
        }
      }
    }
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
