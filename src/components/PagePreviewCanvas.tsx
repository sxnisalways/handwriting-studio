import React, { useEffect, useRef, useState } from 'react';
import type { WriterSettings } from '../types/handwriting';
import type { LayoutLine, LayoutPage } from '../engine/layoutEngine';
import { renderPageToCanvas } from '../engine/paperRenderer';

export interface TapLineInfo {
  lineIndex: number;
  sourceStart: number;
  sourceEnd: number;
  lineText: string;
}

interface PagePreviewCanvasProps {
  page: LayoutPage;
  writerSettings: WriterSettings;
  onTapPosition?: (charIndex: number, lineInfo: TapLineInfo) => void;
}

/**
 * Finds the matching LayoutLine and nearest grapheme-safe UTF-16 character index
 * for a point in PDF coordinates (xPt, yPt).
 */
export function findLineAndCharAtPoint(
  page: LayoutPage,
  xPt: number,
  yPt: number,
  lineHeightPt: number
): { line: LayoutLine; charIndex: number; lineInfo: TapLineInfo } | null {
  const tolerancePt = Math.max(16, lineHeightPt) * 0.6;
  let bestLine: LayoutLine | null = null;
  let bestDist = Infinity;

  for (const line of page.lines) {
    if (line.sourceStart === undefined || line.sourceEnd === undefined) continue;
    const dist = Math.abs(line.baselineYPt - yPt);
    if (dist <= tolerancePt && dist < bestDist) {
      bestDist = dist;
      bestLine = line;
    }
  }

  if (!bestLine || bestLine.sourceStart === undefined || bestLine.sourceEnd === undefined) {
    return null;
  }

  let charIndex = bestLine.sourceStart;
  const spans = bestLine.clusterSpans;
  if (spans && spans.length > 0) {
    if (xPt <= spans[0].xPt) {
      charIndex = spans[0].start;
    } else {
      charIndex = bestLine.sourceEnd;
      for (const span of spans) {
        const spanEndPt = span.xPt + span.advancePt;
        if (xPt <= spanEndPt) {
          const midPt = span.xPt + span.advancePt * 0.5;
          charIndex = xPt < midPt ? span.start : span.end;
          break;
        }
      }
    }
  }

  return {
    line: bestLine,
    charIndex,
    lineInfo: {
      lineIndex: bestLine.lineIndex,
      sourceStart: bestLine.sourceStart,
      sourceEnd: bestLine.sourceEnd,
      lineText: bestLine.sourceText ?? '',
    },
  };
}

export const PagePreviewCanvas: React.FC<PagePreviewCanvasProps> = ({
  page,
  writerSettings,
  onTapPosition,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const [hoveredLineIdx, setHoveredLineIdx] = useState<number | null>(null);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas) return;

    const draw = () => {
      const available = wrapper.getBoundingClientRect().width;
      const isLandscape = page.widthPt > page.heightPt;
      const maxCap = isLandscape ? 780 : 620;
      const targetWidth = Math.max(240, Math.min(maxCap, available - 4));
      renderPageToCanvas(canvas, page, writerSettings, targetWidth);
    };

    draw();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(draw);
      observer.observe(wrapper);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [page, writerSettings]);

  const toPdfCoords = (clientX: number, clientY: number): { xPt: number; yPt: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      xPt: ((clientX - rect.left) / rect.width) * page.widthPt,
      yPt: ((clientY - rect.top) / rect.height) * page.heightPt,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!onTapPosition) return;
    pointerDownRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!onTapPosition || e.pointerType === 'touch') return;
    const pt = toPdfCoords(e.clientX, e.clientY);
    if (!pt) {
      setHoveredLineIdx(null);
      return;
    }
    const hit = findLineAndCharAtPoint(page, pt.xPt, pt.yPt, writerSettings.lineHeight);
    setHoveredLineIdx(hit ? hit.line.lineIndex : null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!onTapPosition) return;
    const start = pointerDownRef.current;
    pointerDownRef.current = null;
    if (start) {
      const dx = Math.abs(e.clientX - start.x);
      const dy = Math.abs(e.clientY - start.y);
      // Ignore drags / scrolls
      if (dx > 8 || dy > 8) return;
    }
    const pt = toPdfCoords(e.clientX, e.clientY);
    if (!pt) return;
    const hit = findLineAndCharAtPoint(page, pt.xPt, pt.yPt, writerSettings.lineHeight);
    if (hit) {
      onTapPosition(hit.charIndex, hit.lineInfo);
    }
  };

  const hoveredLine =
    onTapPosition && hoveredLineIdx !== null
      ? page.lines.find((l) => l.lineIndex === hoveredLineIdx) ?? null
      : null;

  const lineStepPt = Math.max(16, writerSettings.lineHeight);
  const hoverTopPct = hoveredLine
    ? Math.max(0, ((hoveredLine.baselineYPt - lineStepPt * 0.72) / page.heightPt) * 100)
    : 0;
  const hoverHeightPct = Math.max(1.5, ((lineStepPt * 0.96) / page.heightPt) * 100);

  return (
    <div ref={wrapperRef} className="flex w-full justify-center">
      <div className="relative inline-block max-w-full">
        <canvas
          ref={canvasRef}
          data-testid="page-preview-canvas"
          aria-label={`A4 preview page ${page.pageNumber}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            pointerDownRef.current = null;
            setHoveredLineIdx(null);
          }}
          className={`block max-w-full rounded-lg border border-[#D8D0C0] bg-white shadow-md ${
            onTapPosition ? 'cursor-pointer' : ''
          }`}
        />
        {hoveredLine && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 rounded-sm bg-[#1A3C8B]/[0.06] ring-1 ring-[#1A3C8B]/20 transition-all duration-75"
            style={{
              top: `${hoverTopPct}%`,
              height: `${hoverHeightPct}%`,
            }}
          />
        )}
      </div>
    </div>
  );
};
