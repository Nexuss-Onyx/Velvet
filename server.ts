import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  buildCatalogFromPaths,
  buildLfsMediaUrl,
  getSeedCatalog,
  GITHUB_BRANCH,
  GITHUB_OWNER,
  GITHUB_REPO,
  GradeCatalog,
  isValidLibraryPath,
  SYSTEM_PREFIX,
} from './src/engine/catalog';
import { createWasmBlockDirectory, BlockDirectory } from './src/engine/wasmPager';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const SERVER_BLOCK_SIZE = 65536; // 64 KB aligned blocks
const SERVER_MAX_BLOCKS = 512; // 32 MB bounded server cache

interface MetaCacheEntry {
  size: number;
  etag: string;
  resolvedUrl: string;
  expiresAt: number;
}

class ServerRangeCache {
  private directoryPromise: Promise<BlockDirectory>;
  private readonly keyToInt = new Map<string, number>();
  private readonly intToKey = new Map<number, string>();
  private readonly blocks = new Map<number, Uint8Array>();
  private readonly inFlight = new Map<string, Promise<Uint8Array>>();
  private nextIntId = 1;
  private tick = 0;

  constructor(capacityBlocks: number) {
    this.directoryPromise = createWasmBlockDirectory(capacityBlocks);
  }

  private getNumericId(compositeKey: string): number {
    let id = this.keyToInt.get(compositeKey);
    if (id === undefined) {
      id = this.nextIntId++;
      this.keyToInt.set(compositeKey, id);
      this.intToKey.set(id, compositeKey);
    }
    return id;
  }

  async getBlock(
    repoPath: string,
    blockId: number,
    fetcher: () => Promise<Uint8Array>
  ): Promise<Uint8Array> {
    const compositeKey = `${repoPath}::${blockId}`;
    const numId = this.getNumericId(compositeKey);
    const dir = await this.directoryPromise;

    const existing = this.blocks.get(numId);
    if (existing && dir.hasBlock(numId)) {
      dir.touchBlock(numId, existing.byteLength, ++this.tick);
      return existing;
    }

    const pending = this.inFlight.get(compositeKey);
    if (pending) {
      return pending;
    }

    const promise = fetcher()
      .then((data) => {
        this.blocks.set(numId, data);
        const evictedId = dir.touchBlock(numId, data.byteLength, ++this.tick);
        if (evictedId >= 0) {
          this.blocks.delete(evictedId);
          const oldKey = this.intToKey.get(evictedId);
          if (oldKey) {
            this.keyToInt.delete(oldKey);
            this.intToKey.delete(evictedId);
          }
        }
        return data;
      })
      .finally(() => {
        this.inFlight.delete(compositeKey);
      });

    this.inFlight.set(compositeKey, promise);
    return promise;
  }
}

const serverCache = new ServerRangeCache(SERVER_MAX_BLOCKS);
const metaCache = new Map<string, MetaCacheEntry>();
let catalogCache: { data: GradeCatalog[]; expiresAt: number } | null = null;

async function resolveCatalog(): Promise<GradeCatalog[]> {
  const now = Date.now();
  if (catalogCache && catalogCache.expiresAt > now) {
    return catalogCache.data;
  }

  try {
    const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees/${GITHUB_BRANCH}?recursive=1`;
    const res = await fetch(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Digital-Lib/1.0',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (res.ok) {
      const json = (await res.json()) as {
        tree?: Array<{ path?: string; type?: string }>;
      };
      const pdfPaths = (json.tree || [])
        .filter(
          (item) =>
            item.type === 'blob' &&
            typeof item.path === 'string' &&
            item.path.startsWith(SYSTEM_PREFIX) &&
            item.path.toLowerCase().endsWith('.pdf')
        )
        .map((item) => item.path as string);

      if (pdfPaths.length > 0) {
        const built = buildCatalogFromPaths(pdfPaths);
        catalogCache = { data: built, expiresAt: now + 10 * 60 * 1000 };
        return built;
      }
    }
  } catch {
    // Fallback cleanly to deterministic seed catalog
  }

  const seed = getSeedCatalog();
  catalogCache = { data: seed, expiresAt: now + 60 * 1000 };
  return seed;
}

async function resolvePdfMeta(repoPath: string): Promise<MetaCacheEntry> {
  const now = Date.now();
  const cached = metaCache.get(repoPath);
  if (cached && cached.expiresAt > now) {
    return cached;
  }

  const mediaUrl = buildLfsMediaUrl(repoPath);
  const headRes = await fetch(mediaUrl, {
    method: 'HEAD',
    redirect: 'follow',
    headers: {
      'User-Agent': 'Digital-Lib/1.0',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!headRes.ok) {
    throw new Error(`Upstream HEAD failed with status ${headRes.status}`);
  }

  const size = Number.parseInt(headRes.headers.get('content-length') || '0', 10);
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error('Upstream PDF has unknown content-length');
  }

  const entry: MetaCacheEntry = {
    size,
    etag: headRes.headers.get('etag') || `"${size}"`,
    resolvedUrl: headRes.url || mediaUrl,
    expiresAt: now + 10 * 60 * 1000,
  };
  metaCache.set(repoPath, entry);
  return entry;
}

async function fetchUpstreamRange(
  url: string,
  start: number,
  endInclusive: number
): Promise<Uint8Array> {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      Range: `bytes=${start}-${endInclusive}`,
      'User-Agent': 'Digital-Lib/1.0',
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok && res.status !== 206) {
    throw new Error(`Upstream range error (${res.status})`);
  }

  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

function parseByteRangeHeader(
  headerValue: string | undefined,
  totalSize: number
): { start: number; end: number } | null {
  if (!headerValue || !headerValue.startsWith('bytes=')) return null;
  const spec = headerValue.slice(6).split(',')[0].trim();
  const [rawStart, rawEnd] = spec.split('-');
  if (rawStart === '' && rawEnd !== '') {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    const start = Math.max(0, totalSize - suffixLen);
    return { start, end: totalSize - 1 };
  }
  const start = Number.parseInt(rawStart, 10);
  const end = rawEnd === '' ? totalSize - 1 : Number.parseInt(rawEnd, 10);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize
  ) {
    return null;
  }
  return { start, end: Math.min(totalSize - 1, end) };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '15mb' }));

  // Serve PDF.js WebAssembly decoders, CMaps, ICCs, and standard fonts locally
  const pdfjsRoot = path.join(__dirname, 'node_modules', 'pdfjs-dist');
  const staticOpts = { maxAge: '7d', immutable: true };
  app.use('/pdfjs/wasm', express.static(path.join(pdfjsRoot, 'wasm'), staticOpts));
  app.use('/pdfjs/cmaps', express.static(path.join(pdfjsRoot, 'cmaps'), staticOpts));
  app.use('/pdfjs/iccs', express.static(path.join(pdfjsRoot, 'iccs'), staticOpts));
  app.use(
    '/pdfjs/standard_fonts',
    express.static(path.join(pdfjsRoot, 'standard_fonts'), staticOpts)
  );

  app.get('/api/catalog', async (_req, res) => {
    try {
      const grades = await resolveCatalog();
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({ grades });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load catalog' });
    }
  });

  app.get('/api/pdf/meta', async (req, res) => {
    const repoPath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!isValidLibraryPath(repoPath)) {
      res.status(400).json({ error: 'Invalid path' });
      return;
    }

    try {
      const meta = await resolvePdfMeta(repoPath);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({
        size: meta.size,
        etag: meta.etag,
        acceptRanges: true,
        blockSize: SERVER_BLOCK_SIZE,
      });
    } catch (err) {
      res.status(502).json({ error: 'Upstream metadata unavailable' });
    }
  });

  app.get('/api/pdf/range', async (req, res) => {
    const repoPath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!isValidLibraryPath(repoPath)) {
      res.status(400).json({ error: 'Invalid path' });
      return;
    }

    try {
      const meta = await resolvePdfMeta(repoPath);
      const isDownload = req.query.download === '1';

      if (isDownload && !req.headers.range) {
        const upstream = await fetch(meta.resolvedUrl, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Digital-Lib/1.0' },
          signal: AbortSignal.timeout(60000),
        });
        if (!upstream.ok || !upstream.body) {
          res.status(502).end();
          return;
        }
        const fileName = path.basename(repoPath).replace(/"/g, '');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Content-Length', String(meta.size));
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
        res.end();
        return;
      }

      const rangeHeader = req.headers.range;
      const parsed = parseByteRangeHeader(rangeHeader, meta.size);
      if (!parsed) {
        res.status(416).setHeader('Content-Range', `bytes */${meta.size}`).end();
        return;
      }

      const { start, end } = parsed;
      const firstBlock = Math.floor(start / SERVER_BLOCK_SIZE);
      const lastBlock = Math.floor(end / SERVER_BLOCK_SIZE);

      // Coalesce uncached blocks into a minimal upstream fetch if needed
      const blockPromises: Promise<Uint8Array>[] = [];
      for (let b = firstBlock; b <= lastBlock; b++) {
        const blockStart = b * SERVER_BLOCK_SIZE;
        const blockEnd = Math.min(meta.size - 1, blockStart + SERVER_BLOCK_SIZE - 1);
        blockPromises.push(
          serverCache.getBlock(repoPath, b, () =>
            fetchUpstreamRange(meta.resolvedUrl, blockStart, blockEnd)
          )
        );
      }

      const blocks = await Promise.all(blockPromises);
      const totalOutLen = end - start + 1;
      const out = new Uint8Array(totalOutLen);

      let writePos = 0;
      for (let i = 0; i < blocks.length; i++) {
        const blockId = firstBlock + i;
        const blockStart = blockId * SERVER_BLOCK_SIZE;
        const blockData = blocks[i];
        const sliceStart = Math.max(0, start - blockStart);
        const sliceEnd = Math.min(blockData.byteLength, end - blockStart + 1);
        if (sliceEnd > sliceStart) {
          out.set(blockData.subarray(sliceStart, sliceEnd), writePos);
          writePos += sliceEnd - sliceStart;
        }
      }

      res.status(206);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Range', `bytes ${start}-${end}/${meta.size}`);
      res.setHeader('Content-Length', String(out.byteLength));
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
    } catch {
      res.status(502).json({ error: 'Upstream range fetch failed' });
    }
  });

  app.post('/api/agent', async (req, res) => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      return;
    }

    const body = req.body as {
      systemInstruction?: string;
      contents?: unknown[];
      tools?: Array<{
        name: string;
        description: string;
        parameters: Record<string, unknown>;
      }>;
    };

    if (!body || !Array.isArray(body.contents) || body.contents.length === 0) {
      res.status(400).json({ error: 'Invalid agent request payload.' });
      return;
    }

    const extractCleanError = (err: unknown): string => {
      const raw = err instanceof Error ? err.message : 'Agent request failed';
      try {
        const parsed = JSON.parse(raw) as { error?: { message?: string } };
        if (parsed?.error?.message) return parsed.error.message;
      } catch {
        // Not nested JSON
      }
      return raw;
    };

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const buildParams = (modelName: string): Parameters<typeof ai.models.generateContent>[0] => ({
        model: modelName,
        contents: body.contents as Parameters<typeof ai.models.generateContent>[0]['contents'],
        config: {
          ...(modelName === 'gemini-4-hydrogen'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          systemInstruction:
            typeof body.systemInstruction === 'string' ? body.systemInstruction : undefined,
          tools:
            Array.isArray(body.tools) && body.tools.length > 0
              ? ([{ functionDeclarations: body.tools }] as NonNullable<
                  Parameters<typeof ai.models.generateContent>[0]['config']
                >['tools'])
              : undefined,
        },
      });

      const candidates = ['gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
      let lastErr: unknown;
      for (let attempt = 0; attempt < candidates.length; attempt++) {
        try {
          const response = await ai.models.generateContent(buildParams(candidates[attempt]));
          res.json({
            text: response.text ?? '',
            functionCalls: response.functionCalls ?? [],
            modelContent: response.candidates?.[0]?.content ?? null,
          });
          return;
        } catch (err) {
          lastErr = err;
          const msg = extractCleanError(err);
          const isTransient = /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand/i.test(msg);
          if (!isTransient || attempt === candidates.length - 1) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
        }
      }
      throw lastErr;
    } catch (err) {
      res.status(502).json({ error: extractCleanError(err) });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Digital-Lib server running at http://localhost:${PORT}`);
  });
}

startServer();
