import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Camera,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  Maximize2,
  Minus,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { SubjectEntry } from '../engine/catalog';
import { openStreamedPdf, StreamedPdfHandle } from '../engine/pdfStreamTransport';
import { computePageSchedule } from '../engine/wasmPager';
import { PageExportModal } from './PageExportModal';

interface PdfViewerProps {
  subject: SubjectEntry | null;
  isActive?: boolean;
  onMinimizeBook?: () => void;
  onCloseBook: () => void;
  onPageChange?: (page: number, totalPages: number, scrollTop: number) => void;
}

type ViewerStatus = 'idle' | 'loading' | 'ready' | 'error';
type PageState = 'virtual' | 'loading' | 'rendered';

const INITIAL_PREFETCH_PAGES = 10;
const MAX_RESIDENT_CANVASES = 14;
const MIN_SCALE = 0.6;
const MAX_SCALE = 2.4;

export function PdfViewer({
  subject,
  isActive = true,
  onMinimizeBook,
  onCloseBook,
  onPageChange,
}: PdfViewerProps) {
  const [status, setStatus] = useState<ViewerStatus>('idle');
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.15);
  const [baseDims, setBaseDims] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [pageStates, setPageStates] = useState<Record<number, PageState>>({});
  const [reloadNonce, setReloadNonce] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pageContainerRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const handleRef = useRef<StreamedPdfHandle | null>(null);
  const renderTasksRef = useRef<Map<number, RenderTask>>(new Map());
  const renderedPagesRef = useRef<Set<number>>(new Set());
  const inFlightPagesRef = useRef<Set<number>>(new Set());
  const initialPhaseRef = useRef<boolean>(true);
  const scaleRef = useRef<number>(scale);
  const anchorPageRef = useRef<number>(1);
  const scheduleTimerRef = useRef<number | null>(null);
  const savedScrollTopRef = useRef<number>(0);
  const savedPageRef = useRef<number>(1);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;

  scaleRef.current = scale;

  const setPageState = useCallback((pageNum: number, state: PageState) => {
    setPageStates((prev) => {
      if (prev[pageNum] === state) return prev;
      return { ...prev, [pageNum]: state };
    });
  }, []);

  const evictPageCanvas = useCallback(
    (pageNum: number) => {
      const task = renderTasksRef.current.get(pageNum);
      if (task) {
        task.cancel();
        renderTasksRef.current.delete(pageNum);
      }
      inFlightPagesRef.current.delete(pageNum);
      renderedPagesRef.current.delete(pageNum);

      const canvas = canvasRefs.current.get(pageNum);
      if (canvas) {
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        canvas.width = 0;
        canvas.height = 0;
      }
      setPageState(pageNum, 'virtual');
    },
    [setPageState]
  );

  const renderSinglePage = useCallback(
    async (pageNum: number, targetScale: number, generationId: number, activeHandle: StreamedPdfHandle) => {
      if (handleRef.current !== activeHandle) return;
      if (inFlightPagesRef.current.has(pageNum)) return;

      const canvas = canvasRefs.current.get(pageNum);
      if (!canvas) return;

      inFlightPagesRef.current.add(pageNum);
      setPageState(pageNum, 'loading');

      let pageProxy: PDFPageProxy | null = null;
      try {
        pageProxy = await activeHandle.doc.getPage(pageNum);
        if (handleRef.current !== activeHandle || scaleRef.current !== targetScale) {
          return;
        }

        const viewport = pageProxy.getViewport({ scale: targetScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, viewport.width, viewport.height);

        const existingTask = renderTasksRef.current.get(pageNum);
        if (existingTask) {
          existingTask.cancel();
        }

        const task = pageProxy.render({
          canvasContext: ctx,
          canvas,
          viewport,
        });
        renderTasksRef.current.set(pageNum, task);

        await task.promise;
        if (
          handleRef.current !== activeHandle ||
          scaleRef.current !== targetScale ||
          generationId === -1
        ) {
          return;
        }

        renderTasksRef.current.delete(pageNum);
        renderedPagesRef.current.add(pageNum);
        setPageState(pageNum, 'rendered');
      } catch (err) {
        if (
          err &&
          typeof err === 'object' &&
          'name' in err &&
          (err as { name: string }).name === 'RenderingCancelledException'
        ) {
          return;
        }
        if (handleRef.current === activeHandle) {
          setPageState(pageNum, 'virtual');
        }
      } finally {
        inFlightPagesRef.current.delete(pageNum);
        pageProxy?.cleanup();
      }
    },
    [setPageState]
  );

  const runScheduler = useCallback(
    (anchorPage: number) => {
      const activeHandle = handleRef.current;
      if (!activeHandle) return;
      const total = activeHandle.doc.numPages;
      if (total <= 0) return;

      if (anchorPage > INITIAL_PREFETCH_PAGES - 2) {
        initialPhaseRef.current = false;
      }

      const schedule = computePageSchedule({
        numPages: total,
        anchorPage,
        initialPhase: initialPhaseRef.current,
        initialPrefetchCount: INITIAL_PREFETCH_PAGES,
        lookbehindPages: 2,
        lookaheadPages: 5,
        maxResidentPages: MAX_RESIDENT_CANVASES,
        renderedPages: renderedPagesRef.current,
      });

      for (const evictPage of schedule.toEvict) {
        evictPageCanvas(evictPage);
      }

      const targetScale = scaleRef.current;
      // Bounded concurrency queue (2 pages at a time) to avoid main-thread stalls
      const queue = [...schedule.toLoad];
      const worker = async () => {
        while (queue.length > 0) {
          const nextPage = queue.shift();
          if (nextPage === undefined) break;
          if (handleRef.current !== activeHandle || scaleRef.current !== targetScale) break;
          await renderSinglePage(nextPage, targetScale, 0, activeHandle);
        }
      };

      const concurrency = initialPhaseRef.current ? 2 : 2;
      for (let i = 0; i < concurrency; i++) {
        void worker();
      }
    },
    [evictPageCanvas, renderSinglePage]
  );

  const scheduleAroundAnchor = useCallback(
    (anchorPage: number, immediate = false) => {
      anchorPageRef.current = anchorPage;
      if (scheduleTimerRef.current !== null) {
        window.clearTimeout(scheduleTimerRef.current);
        scheduleTimerRef.current = null;
      }
      if (immediate) {
        runScheduler(anchorPage);
      } else {
        scheduleTimerRef.current = window.setTimeout(() => {
          scheduleTimerRef.current = null;
          runScheduler(anchorPageRef.current);
        }, 60);
      }
    },
    [runScheduler]
  );

  // Load selected PDF via RangeStreamTransport (first 10 pages on the fly)
  useEffect(() => {
    setExportOpen(false);
    if (!subject) {
      setStatus('idle');
      setNumPages(0);
      setCurrentPage(1);
      setPageStates({});
      return;
    }

    const abortController = new AbortController();
    let mounted = true;

    const cleanupPrevious = async () => {
      if (scheduleTimerRef.current !== null) {
        window.clearTimeout(scheduleTimerRef.current);
        scheduleTimerRef.current = null;
      }
      for (const task of renderTasksRef.current.values()) {
        task.cancel();
      }
      renderTasksRef.current.clear();
      inFlightPagesRef.current.clear();
      renderedPagesRef.current.clear();
      initialPhaseRef.current = true;
      anchorPageRef.current = 1;

      if (handleRef.current) {
        const prev = handleRef.current;
        handleRef.current = null;
        await prev.destroy().catch(() => undefined);
      }
    };

    const start = async () => {
      await cleanupPrevious();
      if (!mounted || abortController.signal.aborted) return;

      setStatus('loading');
      setNumPages(0);
      setCurrentPage(1);
      setPageStates({});
      savedScrollTopRef.current = 0;
      savedPageRef.current = 1;
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }

      try {
        const handle = await openStreamedPdf(
          subject.path,
          subject.fileName,
          abortController.signal
        );
        if (!mounted || abortController.signal.aborted) {
          await handle.destroy();
          return;
        }

        handleRef.current = handle;

        // Read page 1 natural dimensions so virtualized pages 11..N have true aspect ratio
        const firstPage = await handle.doc.getPage(1);
        if (!mounted || abortController.signal.aborted) {
          await handle.destroy();
          return;
        }
        const vp = firstPage.getViewport({ scale: 1 });
        setBaseDims({ width: vp.width, height: vp.height });
        firstPage.cleanup();

        // Compute balanced initial scale for clean viewport framing
        if (scrollContainerRef.current) {
          const availWidth = Math.max(280, scrollContainerRef.current.clientWidth - 64);
          const availHeight = Math.max(400, scrollContainerRef.current.clientHeight - 48);
          const widthScale = availWidth / vp.width;
          const heightScale = availHeight / vp.height;
          const initialScale = Math.min(1.15, Math.max(0.65, Math.min(widthScale, heightScale * 1.05)));
          setScale(Number(initialScale.toFixed(2)));
          scaleRef.current = Number(initialScale.toFixed(2));
        }

        setNumPages(handle.doc.numPages);
        setStatus('ready');

        // Wait one animation frame for virtual page containers to mount, then stream first 10 pages
        requestAnimationFrame(() => {
          if (mounted && handleRef.current === handle) {
            scheduleAroundAnchor(1, true);
          }
        });
      } catch (err) {
        if (abortController.signal.aborted) return;
        setStatus('error');
      }
    };

    void start();

    return () => {
      mounted = false;
      abortController.abort();
      if (scheduleTimerRef.current !== null) {
        window.clearTimeout(scheduleTimerRef.current);
        scheduleTimerRef.current = null;
      }
      for (const task of renderTasksRef.current.values()) {
        task.cancel();
      }
      renderTasksRef.current.clear();
      if (handleRef.current) {
        const prev = handleRef.current;
        handleRef.current = null;
        void prev.destroy().catch(() => undefined);
      }
    };
  }, [subject, reloadNonce, scheduleAroundAnchor]);

  useEffect(() => {
    if (!subject) return;
    savedPageRef.current = currentPage;
    onPageChangeRef.current?.(currentPage, status === 'ready' ? numPages : 0, savedScrollTopRef.current);
  }, [subject, status, currentPage, numPages]);

  useEffect(() => {
    if (!isActive || status !== 'ready') return;
    const restore = () => {
      const container = scrollContainerRef.current;
      if (!container) return;
      if (savedScrollTopRef.current > 0) {
        container.scrollTop = savedScrollTopRef.current;
      } else if (savedPageRef.current > 1) {
        const pageEl = pageContainerRefs.current.get(savedPageRef.current);
        if (pageEl) {
          pageEl.scrollIntoView({ behavior: 'auto', block: 'start' });
          savedScrollTopRef.current = container.scrollTop;
        }
      }
      scheduleAroundAnchor(savedPageRef.current, true);
    };
    restore();
    const raf = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(raf);
  }, [isActive, status, scheduleAroundAnchor]);

  // Re-render active window cleanly on zoom change
  useEffect(() => {
    if (status !== 'ready' || !handleRef.current) return;
    for (const task of renderTasksRef.current.values()) {
      task.cancel();
    }
    renderTasksRef.current.clear();
    inFlightPagesRef.current.clear();
    renderedPagesRef.current.clear();
    setPageStates({});
    scheduleAroundAnchor(anchorPageRef.current, true);
  }, [scale, status, scheduleAroundAnchor]);

  // Track visible page anchor via scroll geometry + lazy trigger
  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || status !== 'ready' || numPages === 0 || !isActive) return;

    savedScrollTopRef.current = container.scrollTop;

    const containerRect = container.getBoundingClientRect();
    const midY = containerRect.top + containerRect.height * 0.4;

    let closestPage = anchorPageRef.current;
    let closestDist = Number.POSITIVE_INFINITY;

    for (const [pageNum, el] of pageContainerRefs.current.entries()) {
      const rect = el.getBoundingClientRect();
      const center = (rect.top + rect.bottom) / 2;
      const dist = Math.abs(center - midY);
      if (dist < closestDist) {
        closestDist = dist;
        closestPage = pageNum;
      }
    }

    if (closestPage !== currentPage) {
      savedPageRef.current = closestPage;
      setCurrentPage(closestPage);
    }

    if (closestPage !== anchorPageRef.current || closestPage > INITIAL_PREFETCH_PAGES - 2) {
      scheduleAroundAnchor(closestPage, false);
    }
  }, [status, numPages, currentPage, isActive, scheduleAroundAnchor]);

  const scrollToPage = useCallback(
    (targetPage: number) => {
      const clamped = Math.max(1, Math.min(numPages, targetPage));
      savedPageRef.current = clamped;
      const container = scrollContainerRef.current;
      const el = pageContainerRefs.current.get(clamped);
      if (container && el) {
        const targetTop = Math.max(0, el.offsetTop - 24);
        savedScrollTopRef.current = targetTop;
        container.scrollTop = targetTop;
      }
      setCurrentPage(clamped);
      onPageChangeRef.current?.(clamped, numPages, savedScrollTopRef.current);
      scheduleAroundAnchor(clamped, true);
    },
    [numPages, scheduleAroundAnchor]
  );

  const handleFitWidth = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || baseDims.width <= 0) return;
    const availWidth = Math.max(280, container.clientWidth - 48);
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, availWidth / baseDims.width));
    setScale(Number(next.toFixed(2)));
  }, [baseDims.width]);

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages]
  );

  const pageWidthPx = Math.floor(baseDims.width * scale);
  const pageHeightPx = Math.floor(baseDims.height * scale);

  return (
    <main
      aria-hidden={!isActive}
      className={
        isActive
          ? 'flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-100'
          : 'hidden'
      }
    >
      {/* Minimal icon-only monochrome reader toolbar */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-200/70 bg-white px-3">
        <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-500">
          {subject && (
            <span className="truncate font-medium text-zinc-600">
              {subject.grade} · {subject.title}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={status !== 'ready' || currentPage <= 1}
            onClick={() => scrollToPage(currentPage - 1)}
            aria-label="Previous page"
            title="Previous page"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <ChevronUp className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>

          {status === 'ready' && numPages > 0 && (
            <span
              data-testid="page-indicator"
              className="px-1.5 font-mono text-xs tabular-nums text-zinc-700 select-none"
            >
              {currentPage} / {numPages}
            </span>
          )}

          <button
            type="button"
            disabled={status !== 'ready' || currentPage >= numPages}
            onClick={() => scrollToPage(currentPage + 1)}
            aria-label="Next page"
            title="Next page"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <ChevronDown className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>

          <div className="mx-1 h-4 w-px bg-zinc-200/80" aria-hidden="true" />

          <button
            type="button"
            disabled={status !== 'ready' || scale <= MIN_SCALE}
            onClick={() => setScale((s) => Math.max(MIN_SCALE, Number((s - 0.15).toFixed(2))))}
            aria-label="Zoom out"
            title="Zoom out"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <ZoomOut className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={status !== 'ready' || scale >= MAX_SCALE}
            onClick={() => setScale((s) => Math.min(MAX_SCALE, Number((s + 0.15).toFixed(2))))}
            aria-label="Zoom in"
            title="Zoom in"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <ZoomIn className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={status !== 'ready'}
            onClick={handleFitWidth}
            aria-label="Fit width"
            title="Fit width"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <Maximize2 className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
          </button>

          <div className="mx-1 h-4 w-px bg-zinc-200/80" aria-hidden="true" />

          <button
            type="button"
            disabled={status !== 'ready'}
            onClick={() => setExportOpen(true)}
            aria-label="Export pages as JPG zip"
            title="Export pages as JPG zip"
            data-testid="open-export-modal"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <Camera className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>

          {subject ? (
            <a
              href={`/api/pdf/range?path=${encodeURIComponent(subject.path)}&download=1`}
              download={subject.fileName}
              aria-label={`Download ${subject.title}`}
              title={`Download ${subject.title}`}
              className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <Download className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </a>
          ) : (
            <button
              type="button"
              disabled
              aria-label="Download PDF"
              className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-300"
            >
              <Download className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          )}

          <div className="mx-1 h-4 w-px bg-zinc-200/80" aria-hidden="true" />

          {onMinimizeBook && (
            <button
              type="button"
              onClick={onMinimizeBook}
              aria-label="Minimize book"
              title="Minimize"
              data-testid="minimize-pdf-viewer"
              className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <Minus className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={onCloseBook}
            aria-label="Close book"
            title="Close"
            data-testid="close-pdf-viewer"
            className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <X className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main Scroll Viewport */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        data-testid="pdf-scroll-viewport"
        className="mono-scroll relative flex-1 overflow-y-auto px-4 py-6"
      >
        {status === 'idle' && (
          <div className="flex h-full w-full items-center justify-center">
            <BookOpen className="h-9 w-9 stroke-[1.25] text-zinc-300" aria-hidden="true" />
          </div>
        )}

        {status === 'loading' && (
          <div className="flex h-full w-full items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin stroke-[1.75] text-zinc-400" aria-hidden="true" />
          </div>
        )}

        {status === 'error' && (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3">
            <AlertCircle className="h-7 w-7 stroke-[1.5] text-zinc-400" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              aria-label="Retry loading PDF"
              title="Retry"
              className="flex h-9 w-9 items-center justify-center rounded border border-zinc-300 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <RotateCw className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          </div>
        )}

        {status === 'ready' && (
          <div className="mx-auto flex flex-col items-center gap-4">
            {pageNumbers.map((pageNum) => {
              const state = pageStates[pageNum] ?? 'virtual';
              return (
                <div
                  key={pageNum}
                  ref={(el) => {
                    if (el) pageContainerRefs.current.set(pageNum, el);
                    else pageContainerRefs.current.delete(pageNum);
                  }}
                  data-testid={`pdf-page-${pageNum}`}
                  data-page-number={pageNum}
                  data-state={state}
                  style={{ width: pageWidthPx, height: pageHeightPx }}
                  className="relative shrink-0 overflow-hidden border border-zinc-200 bg-white"
                >
                  <canvas
                    ref={(el) => {
                      if (el) canvasRefs.current.set(pageNum, el);
                      else canvasRefs.current.delete(pageNum);
                    }}
                    className="block h-full w-full"
                  />
                  {state === 'loading' && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/70">
                      <Loader2
                        className="h-5 w-5 animate-spin stroke-[1.75] text-zinc-300"
                        aria-hidden="true"
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <PageExportModal
        isOpen={exportOpen && status === 'ready'}
        doc={handleRef.current?.doc ?? null}
        numPages={numPages}
        bookTitle={subject?.title ?? 'pages'}
        onClose={() => setExportOpen(false)}
      />
    </main>
  );
}
