import React, { useCallback, useEffect, useRef } from 'react';
import type { StrokePoint } from '../types/handwriting';
import {
  GUIDE_ASCENDER_RATIO,
  GUIDE_BASELINE_RATIO,
  GUIDE_DESCENDER_RATIO,
  GUIDE_XHEIGHT_RATIO,
  getSvgPathFromStroke,
  renderStrokeOutline,
} from '../engine/strokeUtils';

interface DrawingCanvasProps {
  char: string;
  strokes: StrokePoint[][];
  onStrokesChange: (nextStrokes: StrokePoint[][]) => void;
  onCanvasHeightChange?: (heightPx: number) => void;
  palmRejection: boolean;
  inkColor?: string;
  readOnly?: boolean;
}

export const DrawingCanvas: React.FC<DrawingCanvasProps> = ({
  char,
  strokes,
  onStrokesChange,
  onCanvasHeightChange,
  palmRejection,
  inkColor = '#1A3C8B',
  readOnly = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activeStrokeRef = useRef<StrokePoint[]>([]);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 320, height: 280 });

  const redraw = useCallback(
    (inProgress: StrokePoint[] = []) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { width, height } = sizeRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Warm cream pad background
      ctx.fillStyle = '#FBF8F1';
      ctx.fillRect(0, 0, width, height);

      // Center vertical guide
      ctx.save();
      ctx.strokeStyle = '#E6DFD2';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.moveTo(width / 2, 12);
      ctx.lineTo(width / 2, height - 12);
      ctx.stroke();
      ctx.restore();

      // Horizontal typography guides
      const guides = [
        { ratio: GUIDE_ASCENDER_RATIO, label: 'Ascender', color: '#CBD5E1', dash: [6, 5], width: 1 },
        { ratio: GUIDE_XHEIGHT_RATIO, label: 'x-height', color: '#94A3B8', dash: [5, 5], width: 1 },
        { ratio: GUIDE_BASELINE_RATIO, label: 'Baseline', color: '#DC8A8A', dash: [], width: 1.5 },
        { ratio: GUIDE_DESCENDER_RATIO, label: 'Descender', color: '#CBD5E1', dash: [6, 5], width: 1 },
      ];

      ctx.save();
      ctx.font = '10px system-ui, sans-serif';
      for (const guide of guides) {
        const y = Math.round(height * guide.ratio) + 0.5;
        ctx.strokeStyle = guide.color;
        ctx.lineWidth = guide.width;
        ctx.setLineDash(guide.dash);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = guide.label === 'Baseline' ? '#B45A5A' : '#8590A2';
        ctx.textAlign = 'left';
        ctx.fillText(guide.label, 10, y - 4);
      }
      ctx.restore();

      // Faint ghost glyph template behind the writing space
      const xHeightPx = height * (GUIDE_BASELINE_RATIO - GUIDE_XHEIGHT_RATIO);
      const baselineY = height * GUIDE_BASELINE_RATIO;
      ctx.save();
      ctx.fillStyle = 'rgba(26, 60, 139, 0.08)';
      ctx.font = `${Math.round(xHeightPx * 1.45)}px "Sukhumvit Set", "Thonburi", "Noto Sans Thai", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(char, width / 2, baselineY);
      ctx.restore();

      // Render saved & live strokes via perfect-freehand
      const baseStrokeSize = Math.max(6, xHeightPx * 0.095);
      const allStrokes = inProgress.length > 0 ? [...strokes, inProgress] : strokes;

      ctx.save();
      ctx.fillStyle = inkColor;
      for (const stroke of allStrokes) {
        if (stroke.length === 0) continue;
        const outline = renderStrokeOutline(stroke, baseStrokeSize);
        const pathStr = getSvgPathFromStroke(outline);
        if (pathStr && typeof Path2D !== 'undefined') {
          ctx.fill(new Path2D(pathStr));
        }
      }
      ctx.restore();
    },
    [char, inkColor, strokes]
  );

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(240, Math.round(rect.width));
      const height = Math.max(230, Math.min(340, Math.round(width * 0.62)));
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);

      sizeRef.current = { width, height };
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      onCanvasHeightChange?.(height);
      redraw(activeStrokeRef.current);
    };

    resize();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(resize);
      observer.observe(container);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [onCanvasHeightChange, redraw]);

  useEffect(() => {
    redraw(activeStrokeRef.current);
  }, [redraw]);

  const toCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement> | PointerEvent): StrokePoint => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const pressure = e.pointerType === 'pen' ? Math.max(0.1, e.pressure || 0.5) : 0.5;
    return [x, y, pressure];
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnly) {
      return;
    }
    if (palmRejection && e.pointerType !== 'pen') {
      return;
    }
    if (e.button !== 0 && e.pointerType === 'mouse') {
      return;
    }
    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const point = toCanvasPoint(e);
    activeStrokeRef.current = [point];
    redraw(activeStrokeRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnly || activePointerIdRef.current !== e.pointerId) return;
    if (palmRejection && e.pointerType !== 'pen') return;
    e.preventDefault();

    const nativeEvent = e.nativeEvent;
    const events =
      typeof nativeEvent.getCoalescedEvents === 'function'
        ? nativeEvent.getCoalescedEvents()
        : [nativeEvent];

    const nextPoints = events.map((ev) => toCanvasPoint(ev));
    activeStrokeRef.current = [...activeStrokeRef.current, ...nextPoints];
    redraw(activeStrokeRef.current);
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    activePointerIdRef.current = null;
    const completed = activeStrokeRef.current;
    activeStrokeRef.current = [];
    if (completed.length > 0 && !readOnly) {
      onStrokesChange([...strokes, completed]);
    } else {
      redraw();
    }
  };

  return (
    <div
      ref={containerRef}
      className={`relative w-full overflow-hidden rounded-2xl border-2 bg-[#FBF8F1] shadow-inner ${
        readOnly ? 'border-amber-300/80' : 'border-[#D8D0C0]'
      }`}
    >
      <canvas
        ref={canvasRef}
        data-testid="drawing-canvas"
        aria-label={`Drawing canvas for character ${char}${readOnly ? ' (read-only demo)' : ''}`}
        className={`block w-full select-none touch-none ${
          readOnly ? 'cursor-default opacity-90' : 'cursor-crosshair'
        }`}
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
      />
      {readOnly && (
        <span className="pointer-events-none absolute right-2.5 top-2.5 rounded-lg border border-amber-300 bg-amber-50/95 px-2 py-0.5 text-[11px] font-semibold text-amber-900 shadow-xs">
          อ่านอย่างเดียว (Demo)
        </span>
      )}
    </div>
  );
};
