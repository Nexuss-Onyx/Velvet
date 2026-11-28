import { FormEvent, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Camera, Download, Loader2, RotateCw, X } from 'lucide-react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { parsePageSelection } from '../engine/pageRangeParser';
import { buildZipArchive } from '../engine/zipArchive';

interface PageExportModalProps {
  isOpen: boolean;
  doc: PDFDocumentProxy | null;
  numPages: number;
  bookTitle: string;
  onClose: () => void;
}

type ExportPhase = 'input' | 'processing' | 'ready' | 'error';

const MAX_EXPORT_PIXELS = 12_000_000;

function canvasToJpegBytes(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Canvas export failed'));
          return;
        }
        try {
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        } catch (err) {
          reject(err);
        }
      },
      'image/jpeg',
      quality
    );
  });
}

export function PageExportModal({
  isOpen,
  doc,
  numPages,
  bookTitle,
  onClose,
}: PageExportModalProps) {
  const [phase, setPhase] = useState<ExportPhase>('input');
  const [value, setValue] = useState('');
  const [hasError, setHasError] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [zipUrl, setZipUrl] = useState<string | null>(null);

  const cancelledRef = useRef(false);
  const zipUrlRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const revokeZipUrl = () => {
    if (zipUrlRef.current) {
      URL.revokeObjectURL(zipUrlRef.current);
      zipUrlRef.current = null;
    }
    setZipUrl(null);
  };

  useEffect(() => {
    if (!isOpen) {
      cancelledRef.current = true;
      revokeZipUrl();
      setPhase('input');
      setValue('');
      setHasError(false);
      setProgress({ done: 0, total: 0 });
      return;
    }

    cancelledRef.current = false;
    setPhase('input');
    setHasError(false);
    const id = requestAnimationFrame(() => inputRef.current?.focus());

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener('keydown', onKeyDown);
      cancelledRef.current = true;
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      if (zipUrlRef.current) {
        URL.revokeObjectURL(zipUrlRef.current);
        zipUrlRef.current = null;
      }
    };
  }, []);

  if (!isOpen) return null;

  const startExport = async (pages: number[]) => {
    if (!doc) return;
    cancelledRef.current = false;
    revokeZipUrl();
    setPhase('processing');
    setProgress({ done: 0, total: pages.length });

    // Single reusable offscreen canvas to minimize memory footprint
    const canvas = document.createElement('canvas');
    const padLen = Math.max(3, String(numPages).length);
    const entries: Array<{ name: string; data: Uint8Array }> = [];

    try {
      for (let i = 0; i < pages.length; i++) {
        if (cancelledRef.current) return;
        const pageNum = pages[i];
        let pageProxy: PDFPageProxy | null = null;
        try {
          pageProxy = await doc.getPage(pageNum);
          if (cancelledRef.current) return;

          const baseVp = pageProxy.getViewport({ scale: 1 });
          let exportScale = 2.0;
          const pixelsAt2x = baseVp.width * exportScale * (baseVp.height * exportScale);
          if (pixelsAt2x > MAX_EXPORT_PIXELS) {
            exportScale = Math.sqrt(MAX_EXPORT_PIXELS / (baseVp.width * baseVp.height));
          }

          const viewport = pageProxy.getViewport({ scale: exportScale });
          canvas.width = Math.max(1, Math.floor(viewport.width));
          canvas.height = Math.max(1, Math.floor(viewport.height));

          const ctx = canvas.getContext('2d', { alpha: false });
          if (!ctx) throw new Error('2D context unavailable');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const task = pageProxy.render({
            canvasContext: ctx,
            canvas,
            viewport,
          });
          await task.promise;
          if (cancelledRef.current) return;

          const jpgBytes = await canvasToJpegBytes(canvas, 0.92);
          const padded = String(pageNum).padStart(padLen, '0');
          entries.push({ name: `page-${padded}.jpg`, data: jpgBytes });
          setProgress({ done: i + 1, total: pages.length });
        } finally {
          pageProxy?.cleanup();
        }
      }

      if (cancelledRef.current) return;
      const zipBytes = buildZipArchive(entries);
      const safeBuffer = zipBytes.buffer.slice(
        zipBytes.byteOffset,
        zipBytes.byteOffset + zipBytes.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([safeBuffer], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      zipUrlRef.current = url;
      setZipUrl(url);
      setPhase('ready');
    } catch {
      if (!cancelledRef.current) {
        setPhase('error');
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parsePageSelection(value, numPages);
    if (!parsed.ok) {
      setHasError(true);
      inputRef.current?.focus();
      return;
    }
    setHasError(false);
    void startExport(parsed.pages);
  };

  const safeTitle = bookTitle.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'pages';
  const downloadFileName = `${safeTitle}-pages.zip`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Export pages as JPG zip"
        className="w-full max-w-xs rounded-xl border border-zinc-200 bg-white p-4 shadow-lg"
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-zinc-700">
            <Camera className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            <span className="font-mono text-xs tabular-nums text-zinc-400">
              1–{numPages}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            title="Close"
            className="flex h-7 w-7 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <X className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>

        {phase === 'input' && (
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (hasError) setHasError(false);
              }}
              aria-label="Page numbers"
              aria-invalid={hasError}
              placeholder="1-5, 8, 12"
              data-testid="export-pages-input"
              className={`h-10 min-w-0 flex-1 rounded-lg border bg-zinc-50 px-3 font-mono text-sm tabular-nums text-zinc-900 placeholder:text-zinc-400 focus:bg-white focus:outline-none ${
                hasError
                  ? 'border-zinc-900 ring-2 ring-zinc-900/20'
                  : 'border-zinc-200 focus:border-zinc-900'
              }`}
            />
            <button
              type="submit"
              aria-label="Export JPG zip"
              title="Export"
              data-testid="export-pages-submit"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white transition-colors hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <ArrowRight className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          </form>
        )}

        {phase === 'processing' && (
          <div
            data-testid="export-processing"
            className="flex flex-col items-center justify-center gap-3 py-5"
          >
            <Loader2
              className="h-8 w-8 animate-spin stroke-[1.75] text-zinc-900"
              aria-hidden="true"
            />
            <span className="font-mono text-xs tabular-nums text-zinc-500">
              {progress.done} / {progress.total}
            </span>
          </div>
        )}

        {phase === 'ready' && zipUrl && (
          <div className="flex items-center justify-center py-4">
            <a
              href={zipUrl}
              download={downloadFileName}
              aria-label="Download JPG zip"
              title={downloadFileName}
              data-testid="export-zip-download"
              className="flex h-20 w-20 items-center justify-center rounded-2xl bg-zinc-900 text-white transition-transform hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <Download className="h-9 w-9 stroke-[1.75]" aria-hidden="true" />
            </a>
          </div>
        )}

        {phase === 'error' && (
          <div className="flex flex-col items-center justify-center gap-3 py-4">
            <AlertCircle className="h-7 w-7 stroke-[1.5] text-zinc-500" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setPhase('input')}
              aria-label="Retry export"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <RotateCw className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
