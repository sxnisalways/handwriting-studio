import React, { useEffect, useRef } from 'react';
import type { WriterSettings } from '../types/handwriting';
import type { LayoutPage } from '../engine/layoutEngine';
import { renderPageToCanvas } from '../engine/paperRenderer';

interface PagePreviewCanvasProps {
  page: LayoutPage;
  writerSettings: WriterSettings;
}

export const PagePreviewCanvas: React.FC<PagePreviewCanvasProps> = ({
  page,
  writerSettings,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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

  return (
    <div ref={wrapperRef} className="flex w-full justify-center">
      <canvas
        ref={canvasRef}
        data-testid="page-preview-canvas"
        aria-label={`A4 preview page ${page.pageNumber}`}
        className="max-w-full rounded-lg border border-[#D8D0C0] bg-white shadow-md"
      />
    </div>
  );
};
