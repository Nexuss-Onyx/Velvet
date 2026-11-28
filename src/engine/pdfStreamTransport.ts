import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  BlockDirectory,
  computeMissingBlockRanges,
  createWasmBlockDirectory,
} from './wasmPager';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export const STREAM_BLOCK_SIZE = 65536; // 64 KB aligned blocks
const MAX_CLIENT_BLOCKS = 384; // ~24 MB strict RAM cap per open book

export interface StreamedPdfHandle {
  doc: pdfjsLib.PDFDocumentProxy;
  transport: RangeStreamTransport;
  directory: BlockDirectory;
  totalBytes: number;
  destroy: () => Promise<void>;
}

export class RangeStreamTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly pdfPath: string;
  private readonly directory: BlockDirectory;
  private readonly blocks = new Map<number, Uint8Array>();
  private readonly inFlight = new Map<number, Promise<void>>();
  private readonly controller = new AbortController();
  private tick = 0;
  private aborted = false;

  constructor(
    length: number,
    initialData: Uint8Array | null,
    pdfPath: string,
    directory: BlockDirectory,
    fileName: string
  ) {
    super(length, initialData, false, fileName);
    this.pdfPath = pdfPath;
    this.directory = directory;

    if (initialData && initialData.byteLength > 0) {
      this.storeChunkBlocks(0, initialData);
    }
  }

  private storeChunkBlocks(startOffset: number, chunk: Uint8Array): void {
    let offset = 0;
    while (offset < chunk.byteLength) {
      const absPos = startOffset + offset;
      const blockId = Math.floor(absPos / STREAM_BLOCK_SIZE);
      const blockStart = blockId * STREAM_BLOCK_SIZE;
      const sliceLen = Math.min(STREAM_BLOCK_SIZE, chunk.byteLength - offset);
      const slice = chunk.subarray(offset, offset + sliceLen);

      if (absPos === blockStart && slice.byteLength <= STREAM_BLOCK_SIZE) {
        const copy = new Uint8Array(slice.byteLength);
        copy.set(slice);
        this.blocks.set(blockId, copy);
        const evictedId = this.directory.touchBlock(blockId, copy.byteLength, ++this.tick);
        if (evictedId >= 0) {
          this.blocks.delete(evictedId);
        }
      }
      offset += sliceLen;
    }
  }

  private assembleRange(begin: number, end: number): Uint8Array {
    const out = new Uint8Array(end - begin);
    let pos = begin;
    while (pos < end) {
      const blockId = Math.floor(pos / STREAM_BLOCK_SIZE);
      const blockStart = blockId * STREAM_BLOCK_SIZE;
      const block = this.blocks.get(blockId);
      if (!block) {
        throw new Error(`Missing block ${blockId} while assembling [${begin}, ${end})`);
      }
      this.directory.touchBlock(blockId, block.byteLength, ++this.tick);
      const offsetInBlock = pos - blockStart;
      const copyLen = Math.min(block.byteLength - offsetInBlock, end - pos);
      if (copyLen <= 0) break;
      out.set(block.subarray(offsetInBlock, offsetInBlock + copyLen), pos - begin);
      pos += copyLen;
    }
    return out;
  }

  override requestDataRange(begin: number, end: number): void {
    if (this.aborted) return;
    const clampedBegin = Math.max(0, begin);
    const clampedEnd = Math.min(this.length, end);
    if (clampedBegin >= clampedEnd) {
      this.onDataRange(clampedBegin, new Uint8Array(0));
      return;
    }

    void this.fulfillRange(clampedBegin, clampedEnd);
  }

  private async fulfillRange(begin: number, end: number): Promise<void> {
    try {
      const firstBlock = Math.floor(begin / STREAM_BLOCK_SIZE);
      const lastBlock = Math.floor((end - 1) / STREAM_BLOCK_SIZE);

      // Await any already in-flight blocks intersecting [begin, end)
      const pending: Promise<void>[] = [];
      for (let b = firstBlock; b <= lastBlock; b++) {
        const p = this.inFlight.get(b);
        if (p) pending.push(p);
      }
      if (pending.length > 0) {
        await Promise.all(pending);
      }
      if (this.aborted) return;

      const missingSpans = computeMissingBlockRanges(
        begin,
        end,
        this.length,
        STREAM_BLOCK_SIZE,
        (b) => this.directory.hasBlock(b) && this.blocks.has(b)
      );

      if (missingSpans.length > 0) {
        await Promise.all(
          missingSpans.map((span) => {
            const fetchPromise = this.fetchSpan(span.start, span.end).finally(() => {
              for (let b = span.startBlock; b <= span.endBlock; b++) {
                this.inFlight.delete(b);
              }
            });
            for (let b = span.startBlock; b <= span.endBlock; b++) {
              this.inFlight.set(b, fetchPromise);
            }
            return fetchPromise;
          })
        );
      }

      if (this.aborted) return;
      const data = this.assembleRange(begin, end);
      this.onDataRange(begin, data);
    } catch (err) {
      if (this.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      // Signal empty termination on unrecoverable error so PDF.js doesn't hang
      this.onDataRange(begin, null);
    }
  }

  private async fetchSpan(start: number, end: number): Promise<void> {
    const url = `/api/pdf/range?path=${encodeURIComponent(this.pdfPath)}`;
    const response = await fetch(url, {
      headers: {
        Range: `bytes=${start}-${end - 1}`,
      },
      signal: this.controller.signal,
    });

    if (!response.ok && response.status !== 206) {
      throw new Error(`Range fetch failed (${response.status})`);
    }

    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (!this.aborted) {
      this.storeChunkBlocks(start, bytes);
    }
  }

  override abort(): void {
    this.aborted = true;
    this.controller.abort();
    this.inFlight.clear();
    this.blocks.clear();
    this.directory.clear();
  }
}

export async function openStreamedPdf(
  pdfPath: string,
  fileName: string,
  signal: AbortSignal
): Promise<StreamedPdfHandle> {
  const metaRes = await fetch(`/api/pdf/meta?path=${encodeURIComponent(pdfPath)}`, {
    signal,
  });
  if (!metaRes.ok) {
    throw new Error(`Failed to resolve PDF metadata (${metaRes.status})`);
  }
  const meta = (await metaRes.json()) as {
    size: number;
    acceptRanges: boolean;
  };

  if (!meta.size || meta.size <= 0) {
    throw new Error('Invalid PDF size');
  }

  // Fetch only the first 64 KB block to bootstrap the PDF header/linearization dict
  const initEnd = Math.min(meta.size, STREAM_BLOCK_SIZE) - 1;
  const initRes = await fetch(`/api/pdf/range?path=${encodeURIComponent(pdfPath)}`, {
    headers: {
      Range: `bytes=0-${initEnd}`,
    },
    signal,
  });
  if (!initRes.ok && initRes.status !== 206) {
    throw new Error(`Initial block fetch failed (${initRes.status})`);
  }
  const initialData = new Uint8Array(await initRes.arrayBuffer());

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const directory = await createWasmBlockDirectory(MAX_CLIENT_BLOCKS);
  const transport = new RangeStreamTransport(
    meta.size,
    initialData,
    pdfPath,
    directory,
    fileName
  );

  const loadingTask = pdfjsLib.getDocument({
    range: transport,
    rangeChunkSize: STREAM_BLOCK_SIZE,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: false,
    useWasm: true,
    wasmUrl: '/pdfjs/wasm/',
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    iccUrl: '/pdfjs/iccs/',
    canvasMaxAreaInBytes: 16 * 1024 * 1024,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  });

  const onAbort = () => {
    transport.abort();
    void loadingTask.destroy();
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const doc = await loadingTask.promise;
  signal.removeEventListener('abort', onAbort);

  return {
    doc,
    transport,
    directory,
    totalBytes: meta.size,
    destroy: async () => {
      transport.abort();
      await loadingTask.destroy();
    },
  };
}
