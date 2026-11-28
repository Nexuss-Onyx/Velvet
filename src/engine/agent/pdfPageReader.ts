import type { PDFPageProxy } from 'pdfjs-dist';
import { openStreamedPdf, StreamedPdfHandle } from '../pdfStreamTransport';
import {
  clampPageRange,
  ExtractedPageData,
  formatExtractedPdfPages,
  MAX_PAGES_PER_READ,
  PdfReadResult,
  shouldUseOcrFallback,
} from './tools';

const MAX_CACHED_HANDLES = 2;
const MAX_OCR_WIDTH = 1280;
const OCR_JPEG_QUALITY = 0.84;

const handleCache = new Map<string, StreamedPdfHandle>();

async function getCachedHandle(path: string, signal: AbortSignal): Promise<StreamedPdfHandle> {
  const existing = handleCache.get(path);
  if (existing) {
    handleCache.delete(path);
    handleCache.set(path, existing);
    return existing;
  }

  const fileName = path.split('/').pop() || 'document.pdf';
  const handle = await openStreamedPdf(path, fileName, signal);
  handleCache.set(path, handle);

  while (handleCache.size > MAX_CACHED_HANDLES) {
    const oldestKey = handleCache.keys().next().value;
    if (!oldestKey) break;
    const oldHandle = handleCache.get(oldestKey);
    handleCache.delete(oldestKey);
    if (oldHandle) {
      void oldHandle.destroy().catch(() => undefined);
    }
  }

  return handle;
}

export function disposeCachedAgentPdfHandles(): void {
  for (const handle of handleCache.values()) {
    void handle.destroy().catch(() => undefined);
  }
  handleCache.clear();
}

function canvasToBase64Jpeg(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode OCR page image'));
          return;
        }
        try {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let bin = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          resolve(btoa(bin));
        } catch (err) {
          reject(err);
        }
      },
      'image/jpeg',
      OCR_JPEG_QUALITY
    );
  });
}

async function renderPageForOcr(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement
): Promise<string> {
  const baseVp = page.getViewport({ scale: 1 });
  const scale = Math.min(2.0, Math.max(1.0, MAX_OCR_WIDTH / Math.max(1, baseVp.width)));
  const viewport = page.getViewport({ scale });

  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('2D canvas unavailable for OCR rendering');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    canvas,
    viewport,
  }).promise;

  return canvasToBase64Jpeg(canvas);
}

/**
 * Lazily streams only the requested pages over HTTP 206 byte ranges.
 * Uses embedded text extraction first and renders JPEG frames on demand
 * when pages are scanned/image-based (or when forceOcr is requested).
 */
export async function readStreamedPdfPages(
  path: string,
  requestedStart: number,
  requestedEnd: number | undefined,
  forceOcr: boolean,
  signal: AbortSignal
): Promise<PdfReadResult> {
  const handle = await getCachedHandle(path, signal);
  const totalPages = handle.doc.numPages;
  const { startPage, endPage, truncatedBySpan } = clampPageRange(
    requestedStart,
    requestedEnd,
    totalPages,
    MAX_PAGES_PER_READ
  );

  const pages: ExtractedPageData[] = [];
  const ocrImages: Array<{ pageNum: number; mimeType: 'image/jpeg'; data: string }> = [];
  let reusableCanvas: HTMLCanvasElement | null = null;

  try {
    for (let pageNum = startPage; pageNum <= endPage; pageNum++) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      let pageProxy: PDFPageProxy | null = null;
      try {
        pageProxy = await handle.doc.getPage(pageNum);
        const textContent = await pageProxy.getTextContent();
        const rawText = (textContent.items as Array<{ str?: string }>)
          .map((item) => item.str ?? '')
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();

        let ocrBase64: string | undefined;
        if (shouldUseOcrFallback(rawText, forceOcr)) {
          if (!reusableCanvas) {
            reusableCanvas = document.createElement('canvas');
          }
          ocrBase64 = await renderPageForOcr(pageProxy, reusableCanvas);
          ocrImages.push({
            pageNum,
            mimeType: 'image/jpeg',
            data: ocrBase64,
          });
        }

        pages.push({
          pageNum,
          text: rawText,
          ocrImageBase64: ocrBase64,
        });
      } finally {
        pageProxy?.cleanup();
      }
    }
  } finally {
    if (reusableCanvas) {
      reusableCanvas.width = 0;
      reusableCanvas.height = 0;
    }
  }

  return {
    path,
    totalPages,
    startPage,
    endPage,
    formattedText: formatExtractedPdfPages(pages, totalPages, truncatedBySpan),
    ocrImages,
  };
}
