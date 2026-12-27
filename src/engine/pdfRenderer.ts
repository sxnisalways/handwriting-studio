import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;

async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((pdfjsLib) => {
      const workerUrl = new URL(
        'pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url
      ).toString();
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
      return pdfjsLib;
    });
  }
  return pdfjsPromise;
}

export interface LoadedPdfInfo {
  doc: PDFDocumentProxy;
  numPages: number;
  destroy: () => Promise<void>;
}

export interface RenderedPdfPageMetrics {
  widthPt: number;
  heightPt: number;
  widthPx: number;
  heightPx: number;
}

/**
 * Loads raw PDF bytes with lazy-loaded pdfjs-dist.
 * Copies bytes via slice() so transferring to the PDF.js worker never detaches
 * the caller's original Uint8Array needed for later vector PDF export.
 */
export async function loadPdfDocument(bytes: Uint8Array): Promise<LoadedPdfInfo> {
  const pdfjsLib = await loadPdfJs();
  const task = pdfjsLib.getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  return {
    doc,
    numPages: doc.numPages,
    destroy: async () => {
      try {
        await task.destroy();
      } catch {
        // Ignore teardown errors when switching documents
      }
    },
  };
}

export async function renderPdfPageToCanvas(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  displayWidthPx: number,
  activeRenderRef?: { current: RenderTask | null }
): Promise<RenderedPdfPageMetrics> {
  if (activeRenderRef?.current) {
    try {
      activeRenderRef.current.cancel();
    } catch {
      // Ignore cancel errors from already completed tasks
    }
    activeRenderRef.current = null;
  }

  const page = await doc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const safeDisplayWidth = Math.max(240, Math.round(displayWidthPx));
  const cssScale = safeDisplayWidth / baseViewport.width;
  const displayHeightPx = Math.round(baseViewport.height * cssScale);
  const dpr = typeof window !== 'undefined' ? Math.min(2.5, window.devicePixelRatio || 1) : 1;

  const viewport = page.getViewport({ scale: cssScale * dpr });
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  canvas.style.width = `${safeDisplayWidth}px`;
  canvas.style.height = `${displayHeightPx}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      widthPt: baseViewport.width,
      heightPt: baseViewport.height,
      widthPx: safeDisplayWidth,
      heightPx: displayHeightPx,
    };
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const renderTask = page.render({
    canvas,
    canvasContext: ctx,
    viewport,
  });

  if (activeRenderRef) {
    activeRenderRef.current = renderTask;
  }

  await renderTask.promise;

  if (activeRenderRef && activeRenderRef.current === renderTask) {
    activeRenderRef.current = null;
  }

  return {
    widthPt: baseViewport.width,
    heightPt: baseViewport.height,
    widthPx: safeDisplayWidth,
    heightPx: displayHeightPx,
  };
}
