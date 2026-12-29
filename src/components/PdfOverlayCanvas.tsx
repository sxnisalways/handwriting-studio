import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { A4_HEIGHT_PT, A4_WIDTH_PT, layoutOverlayBox } from '../engine/layoutEngine';
import { renderPdfPageToCanvas } from '../engine/pdfRenderer';
import {
  getPenPresetConfig,
  type HandwritingProfile,
  type HumanizerSettings,
  type OverlayBox,
} from '../types/handwriting';

interface PdfOverlayCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number; // 1-based
  boxes: OverlayBox[];
  selectedBoxId: string | null;
  profile: HandwritingProfile;
  humanizerSettings: HumanizerSettings;
  onSelectBox: (boxId: string | null) => void;
  onUpdateBox: (boxId: string, patch: Partial<OverlayBox>) => void;
  onPageSizeChange?: (size: { widthPt: number; heightPt: number }) => void;
}

const MIN_BOX_WIDTH_PT = 64;
const MIN_BOX_HEIGHT_PT = 36;

type DragMode = 'move' | 'resize';

interface DragState {
  boxId: string;
  mode: DragMode;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startXPt: number;
  startYPt: number;
  startWidthPt: number;
  startHeightPt: number;
  ptPerPxX: number;
  ptPerPxY: number;
}

export const PdfOverlayCanvas: React.FC<PdfOverlayCanvasProps> = ({
  pdfDoc,
  pageNumber,
  boxes,
  selectedBoxId,
  profile,
  humanizerSettings,
  onSelectBox,
  onUpdateBox,
  onPageSizeChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [displayWidthPx, setDisplayWidthPx] = useState<number>(560);
  const [pageSizePt, setPageSizePt] = useState<{ widthPt: number; heightPt: number }>({
    widthPt: A4_WIDTH_PT,
    heightPt: A4_HEIGHT_PT,
  });
  const [renderError, setRenderError] = useState<string>('');
  const [isRendering, setIsRendering] = useState<boolean>(false);

  // Measure container width responsively without causing horizontal overflow
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateWidth = () => {
      const w = Math.max(240, Math.floor(container.getBoundingClientRect().width));
      setDisplayWidthPx((prev) => (Math.abs(prev - w) >= 2 ? w : prev));
    };

    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateWidth);
      observer.observe(container);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  // Render active PDF page onto high-DPI canvas via lazy-loaded pdfjs-dist
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    setIsRendering(true);
    setRenderError('');

    renderPdfPageToCanvas(pdfDoc, pageNumber, canvas, displayWidthPx, renderTaskRef)
      .then((metrics) => {
        if (cancelled) return;
        const nextSize = { widthPt: metrics.widthPt, heightPt: metrics.heightPt };
        setPageSizePt(nextSize);
        onPageSizeChange?.(nextSize);
        setIsRendering(false);
      })
      .catch((err) => {
        if (cancelled) return;
        // Ignore cancellation exceptions when switching pages or resizing rapidly
        if (err && typeof err === 'object' && 'name' in err && err.name === 'RenderingCancelledException') {
          return;
        }
        setRenderError(err instanceof Error ? err.message : 'ไม่สามารถแสดงหน้า PDF นี้ได้');
        setIsRendering(false);
      });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, displayWidthPx, onPageSizeChange]);

  const pageBoxes = useMemo(
    () => boxes.filter((b) => b.pageIndex === pageNumber - 1),
    [boxes, pageNumber]
  );

  const boxLayouts = useMemo(() => {
    const map = new Map<string, ReturnType<typeof layoutOverlayBox>>();
    for (const box of pageBoxes) {
      map.set(box.id, layoutOverlayBox(box, profile, humanizerSettings));
    }
    return map;
  }, [pageBoxes, profile, humanizerSettings]);

  const beginDrag = (
    e: React.PointerEvent<HTMLElement>,
    box: OverlayBox,
    mode: DragMode
  ) => {
    e.stopPropagation();
    e.preventDefault();
    onSelectBox(box.id);

    const overlayEl = overlayRef.current;
    if (!overlayEl) return;
    const rect = overlayEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      boxId: box.id,
      mode,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startXPt: box.xPt,
      startYPt: box.yPt,
      startWidthPt: box.widthPt,
      startHeightPt: box.heightPt,
      ptPerPxX: pageSizePt.widthPt / rect.width,
      ptPerPxY: pageSizePt.heightPt / rect.height,
    };
  };

  const handleDragMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    e.preventDefault();

    const dxPt = (e.clientX - drag.startClientX) * drag.ptPerPxX;
    const dyPt = (e.clientY - drag.startClientY) * drag.ptPerPxY;

    if (drag.mode === 'move') {
      const nextX = Math.max(0, Math.min(pageSizePt.widthPt - drag.startWidthPt, drag.startXPt + dxPt));
      const nextY = Math.max(0, Math.min(pageSizePt.heightPt - drag.startHeightPt, drag.startYPt + dyPt));
      onUpdateBox(drag.boxId, {
        xPt: Number(nextX.toFixed(1)),
        yPt: Number(nextY.toFixed(1)),
      });
    } else {
      const maxW = pageSizePt.widthPt - drag.startXPt;
      const maxH = pageSizePt.heightPt - drag.startYPt;
      const nextW = Math.max(MIN_BOX_WIDTH_PT, Math.min(maxW, drag.startWidthPt + dxPt));
      const nextH = Math.max(MIN_BOX_HEIGHT_PT, Math.min(maxH, drag.startHeightPt + dyPt));
      onUpdateBox(drag.boxId, {
        widthPt: Number(nextW.toFixed(1)),
        heightPt: Number(nextH.toFixed(1)),
      });
    }
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    dragRef.current = null;
  };

  return (
    <div ref={containerRef} className="w-full min-w-0">
      <div
        className="relative mx-auto w-fit max-w-full overflow-hidden rounded-lg bg-white shadow-md ring-1 ring-black/10"
        onPointerDown={() => onSelectBox(null)}
      >
        <canvas
          ref={canvasRef}
          data-testid="pdf-overlay-canvas"
          className="block max-w-full"
        />

        {/* Exact 1:1 PDF-point coordinate interactive overlay */}
        <div
          ref={overlayRef}
          data-testid="pdf-overlay-layer"
          className="absolute inset-0"
        >
          {/* Crisp Vector SVG Preview Layer matching exportOverlayToVectorPdf 1:1 */}
          <svg
            viewBox={`0 0 ${pageSizePt.widthPt} ${pageSizePt.heightPt}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            {pageBoxes.map((box) => {
              const layout = boxLayouts.get(box.id);
              if (!layout || layout.glyphs.length === 0) return null;
              const presetConfig = getPenPresetConfig(box.penPreset);
              const boxOpacity = presetConfig.opacity;
              const isBallpen = presetConfig.id === 'ballpen';
              return (
                <g key={box.id}>
                  {layout.glyphs.map((glyph, gIdx) => {
                    const color = glyph.isFallback ? '#94A3B8' : box.inkColor;
                    const opacity = glyph.isFallback ? 0.36 : boxOpacity;
                    if (
                      isBallpen &&
                      glyph.centerlinePaths &&
                      glyph.centerlinePaths.length > 0 &&
                      glyph.strokeWidth
                    ) {
                      return glyph.centerlinePaths.map((d, pIdx) => (
                        <path
                          key={`${gIdx}-c-${pIdx}`}
                          d={d}
                          fill="none"
                          stroke={color}
                          strokeWidth={glyph.strokeWidth}
                          strokeOpacity={opacity}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ));
                    }
                    return glyph.svgPaths.map((d, pIdx) => (
                      <path
                        key={`${gIdx}-${pIdx}`}
                        d={d}
                        fill={color}
                        fillOpacity={opacity}
                      />
                    ));
                  })}
                </g>
              );
            })}
          </svg>

          {/* Draggable / Resizable Box Handles */}
          {pageBoxes.map((box, idx) => {
            const isSelected = box.id === selectedBoxId;
            const layout = boxLayouts.get(box.id);
            const leftPct = (box.xPt / pageSizePt.widthPt) * 100;
            const topPct = (box.yPt / pageSizePt.heightPt) * 100;
            const widthPct = (box.widthPt / pageSizePt.widthPt) * 100;
            const heightPct = (box.heightPt / pageSizePt.heightPt) * 100;

            return (
              <div
                key={box.id}
                data-testid={`overlay-box-${idx}`}
                data-box-id={box.id}
                role="button"
                tabIndex={0}
                aria-label={`Handwriting overlay box ${idx + 1}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectBox(box.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectBox(box.id);
                  }
                }}
                onPointerDown={(e) => beginDrag(e, box, 'move')}
                onPointerMove={handleDragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                  touchAction: 'none',
                }}
                className={`absolute cursor-move select-none rounded-sm transition-colors ${
                  isSelected
                    ? 'border-2 border-[#1A3C8B] bg-[#1A3C8B]/[0.04] shadow-xs'
                    : 'border border-dashed border-[#1A3C8B]/55 bg-transparent hover:border-[#1A3C8B]'
                }`}
              >
                {/* Compact top badge */}
                <span
                  className={`pointer-events-none absolute -top-5 left-0 inline-flex items-center gap-1 whitespace-nowrap rounded-t px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                    isSelected
                      ? 'bg-[#1A3C8B] text-white'
                      : 'bg-[#1A3C8B]/75 text-white'
                  }`}
                >
                  <span>#{idx + 1}</span>
                  {layout?.overflowed && <span className="text-amber-300">ล้นกรอบ</span>}
                </span>

                {/* Placeholder hint when box has no text */}
                {!box.text.trim() && (
                  <span className="pointer-events-none flex h-full w-full items-center justify-center px-2 text-center text-[11px] font-medium text-[#1A3C8B]/60">
                    พิมพ์ข้อความในแถบด้านข้าง
                  </span>
                )}

                {/* Bottom-right resize handle (touch-action: none for iPad Apple Pencil) */}
                {isSelected && (
                  <div
                    data-testid={`overlay-resize-${idx}`}
                    aria-label="Resize handwriting box"
                    onPointerDown={(e) => beginDrag(e, box, 'resize')}
                    onPointerMove={handleDragMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    style={{ touchAction: 'none' }}
                    className="absolute -bottom-2 -right-2 flex h-5 w-5 cursor-nwse-resize items-center justify-center rounded-full border-2 border-white bg-[#1A3C8B] shadow-sm"
                  >
                    <span className="block h-1.5 w-1.5 rounded-full bg-white" />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {isRendering && (
          <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
            <span className="rounded-lg bg-slate-900/75 px-2.5 py-1 text-xs font-medium text-white">
              กำลังเรนเดอร์หน้า PDF...
            </span>
          </div>
        )}

        {renderError && (
          <div className="p-4 text-center text-sm font-medium text-red-700">
            {renderError}
          </div>
        )}
      </div>
    </div>
  );
};
