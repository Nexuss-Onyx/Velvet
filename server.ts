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
import {
  extractCleanGeminiError,
  GeminiModelRouter,
  GeminiModelSpec,
  sanitizeContentsForModel,
} from './src/engine/agent/modelRouter';
import {
  extractNonThoughtText,
  formatSseEvent,
  mergeStreamedModelParts,
} from './src/engine/agent/sseStream';
import type { AgentPart } from './src/engine/agent/agentLoop';
import { createWasmBlockDirectory, BlockDirectory } from './src/engine/wasmPager';
import {
  buildClearSessionCookieHeader,
  buildGoogleOAuthAuthorizeUrl,
  buildOAuthCallbackHtml,
  buildSessionCookieHeader,
  createOAuthStateToken,
  createSessionToken,
  getOrCreateSessionSecret,
  isTrustedMutationRequest,
  parseCookieHeader,
  resolveOAuthOrigins,
  SESSION_COOKIE_NAME,
  SessionUser,
  verifyOAuthStateToken,
  verifySessionToken,
} from './src/server/authCore';
import {
  deletePostgresUserThread,
  isPostgresConfigured,
  listPostgresUserThreads,
  syncPostgresUserThreads,
  upsertPostgresUser,
} from './src/server/postgres';
import type { ChatThread } from './src/engine/chatPersistence';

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
const agentModelRouter = new GeminiModelRouter();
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
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));

  const sessionSecret = getOrCreateSessionSecret(process.env.SESSION_SECRET);

  const getGoogleOAuthConfig = () => {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
    return {
      clientId,
      clientSecret,
      configured: Boolean(clientId && clientSecret),
    };
  };

  const getAuthenticatedUser = (req: express.Request): SessionUser | null => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return null;
    return verifySessionToken(token, sessionSecret);
  };

  const getRequestedOrigin = (req: express.Request): string | undefined => {
    if (typeof req.query.origin === 'string' && req.query.origin.trim()) {
      return req.query.origin.trim();
    }
    if (typeof req.headers.origin === 'string' && req.headers.origin.trim()) {
      return req.headers.origin.trim();
    }
    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0].trim()
        : '';
    const host = forwardedHost || (typeof req.headers.host === 'string' ? req.headers.host : '');
    if (host) {
      const forwardedProto =
        typeof req.headers['x-forwarded-proto'] === 'string'
          ? req.headers['x-forwarded-proto'].split(',')[0].trim()
          : '';
      const proto = forwardedProto || (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
      return `${proto}://${host}`;
    }
    return process.env.APP_URL;
  };

  const checkTrustedMutation = (req: express.Request): boolean =>
    isTrustedMutationRequest({
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
      host: typeof req.headers.host === 'string' ? req.headers.host : undefined,
      forwardedHost:
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host']
          : undefined,
      xRequestedWith:
        typeof req.headers['x-requested-with'] === 'string'
          ? req.headers['x-requested-with']
          : undefined,
      appUrlEnv: process.env.APP_URL,
    });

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

  app.get('/api/auth/session', (req, res) => {
    const user = getAuthenticatedUser(req);
    const oauth = getGoogleOAuthConfig();
    const { redirectUri } = resolveOAuthOrigins(getRequestedOrigin(req), process.env.APP_URL);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      user,
      oauthConfigured: oauth.configured,
      cloudAvailable: isPostgresConfigured(),
      redirectUri,
    });
  });

  app.get('/api/auth/url', (req, res) => {
    const oauth = getGoogleOAuthConfig();
    const { origin, redirectUri } = resolveOAuthOrigins(
      getRequestedOrigin(req),
      process.env.APP_URL
    );
    res.setHeader('Cache-Control', 'no-store');
    if (!oauth.configured) {
      res.json({ configured: false, redirectUri });
      return;
    }
    const state = createOAuthStateToken(redirectUri, origin, sessionSecret);
    const url = buildGoogleOAuthAuthorizeUrl({
      clientId: oauth.clientId,
      redirectUri,
      state,
    });
    res.json({ configured: true, url, redirectUri });
  });

  const handleOAuthCallback = async (req: express.Request, res: express.Response) => {
    const { origin: fallbackOrigin } = resolveOAuthOrigins(
      getRequestedOrigin(req),
      process.env.APP_URL
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    const oauth = getGoogleOAuthConfig();
    if (!oauth.configured) {
      res.status(503).send(
        buildOAuthCallbackHtml({
          ok: false,
          error: 'Google OAuth is not configured on the server.',
          targetOrigin: fallbackOrigin,
        })
      );
      return;
    }

    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const rawState = typeof req.query.state === 'string' ? req.query.state : '';
    const parsedState = verifyOAuthStateToken(rawState, sessionSecret, process.env.APP_URL);
    const targetOrigin = parsedState?.targetOrigin || fallbackOrigin;

    if (oauthError) {
      res.status(400).send(
        buildOAuthCallbackHtml({
          ok: false,
          error: oauthError === 'access_denied' ? 'Sign-in was canceled.' : `Sign-in failed (${oauthError}).`,
          targetOrigin,
        })
      );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code || !parsedState) {
      res.status(400).send(
        buildOAuthCallbackHtml({
          ok: false,
          error: 'Invalid or expired sign-in state. Please try again.',
          targetOrigin,
        })
      );
      return;
    }

    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: oauth.clientId,
          client_secret: oauth.clientSecret,
          redirect_uri: parsedState.redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });

      if (!tokenRes.ok) {
        throw new Error(`Token exchange failed (${tokenRes.status})`);
      }

      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        throw new Error('Missing access token from Google');
      }

      const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!profileRes.ok) {
        throw new Error(`Profile lookup failed (${profileRes.status})`);
      }

      const profile = (await profileRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };

      if (!profile.sub || !profile.email || profile.email_verified === false) {
        throw new Error('Google account email could not be verified.');
      }

      const sessionUser: SessionUser = {
        sub: String(profile.sub),
        email: String(profile.email),
        name:
          typeof profile.name === 'string' && profile.name.trim()
            ? profile.name.trim()
            : String(profile.email),
        picture: typeof profile.picture === 'string' ? profile.picture : null,
      };

      if (isPostgresConfigured()) {
        upsertPostgresUser(sessionUser).catch(() => undefined);
      }

      const sessionToken = createSessionToken(sessionUser, sessionSecret);
      res.setHeader('Set-Cookie', buildSessionCookieHeader(sessionToken));
      res.status(200).send(
        buildOAuthCallbackHtml({
          ok: true,
          user: sessionUser,
          targetOrigin: parsedState.targetOrigin,
        })
      );
    } catch (err) {
      res.status(502).send(
        buildOAuthCallbackHtml({
          ok: false,
          error: err instanceof Error ? err.message : 'Google sign-in failed.',
          targetOrigin,
        })
      );
    }
  };

  app.get(['/auth/callback', '/auth/callback/'], handleOAuthCallback);

  app.post('/api/auth/logout', (req, res) => {
    if (!checkTrustedMutation(req)) {
      res.status(403).json({ error: 'Untrusted request origin' });
      return;
    }
    res.setHeader('Set-Cookie', buildClearSessionCookieHeader());
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/chats', async (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await listPostgresUserThreads(user.sub);
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to load chat history' });
    }
  });

  app.post('/api/chats/sync', async (req, res) => {
    if (!checkTrustedMutation(req)) {
      res.status(403).json({ error: 'Untrusted request origin' });
      return;
    }
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const body = req.body as { threads?: unknown };
    if (!body || !Array.isArray(body.threads)) {
      res.status(400).json({ error: 'Invalid threads payload' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await syncPostgresUserThreads(user, body.threads as ChatThread[]);
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to sync chat history' });
    }
  });

  app.delete('/api/chats/:threadId', async (req, res) => {
    if (!checkTrustedMutation(req)) {
      res.status(403).json({ error: 'Untrusted request origin' });
      return;
    }
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const threadId = typeof req.params.threadId === 'string' ? req.params.threadId.trim() : '';
    if (!threadId || threadId.length > 128) {
      res.status(400).json({ error: 'Invalid thread id' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    try {
      const cloudAvailable = await deletePostgresUserThread(user.sub, threadId);
      res.json({ ok: true, cloudAvailable });
    } catch {
      res.status(500).json({ error: 'Failed to delete chat thread' });
    }
  });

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
      stream?: boolean;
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

    const wantsStream =
      body.stream === true ||
      Boolean(req.headers.accept && req.headers.accept.includes('text/event-stream'));

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const buildParams = (
        spec: GeminiModelSpec
      ): Parameters<typeof ai.models.generateContent>[0] => ({
        model: spec.id,
        contents: sanitizeContentsForModel(
          body.contents!,
          spec.supportsThinkingLevel
        ) as Parameters<typeof ai.models.generateContent>[0]['contents'],
        config: {
          ...(spec.preferredThinkingLevel === 'LOW'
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

      if (!wantsStream) {
        const { result: response } = await agentModelRouter.execute((spec) =>
          ai.models.generateContent(buildParams(spec))
        );

        res.json({
          text: response.text ?? '',
          functionCalls: response.functionCalls ?? [],
          modelContent: response.candidates?.[0]?.content ?? null,
        });
        return;
      }

      // Pull first chunk inside router.execute so pre-stream 429/503/404 errors
      // transparently fall back across models before sending SSE headers.
      const {
        result: { iterator, firstChunk },
        modelUsed,
      } = await agentModelRouter.execute(async (spec) => {
        if (clientClosed) {
          throw new DOMException('Client disconnected', 'AbortError');
        }
        const stream = await ai.models.generateContentStream(buildParams(spec));
        const iter = stream[Symbol.asyncIterator]();
        const first = await iter.next();
        return { iterator: iter, firstChunk: first };
      });

      if (clientClosed) {
        await iterator.return?.(undefined).catch(() => undefined);
        return;
      }

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const keepalive = setInterval(() => {
        if (!clientClosed && !res.writableEnded) {
          res.write(': keepalive\n\n');
        }
      }, 12_000);

      let fullText = '';
      let mergedParts: AgentPart[] = [];
      const fallbackFunctionCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];

      const emitChunk = (chunk: Awaited<ReturnType<typeof iterator.next>>['value']) => {
        if (!chunk) return;
        const rawParts = chunk.candidates?.[0]?.content?.parts as AgentPart[] | undefined;
        const delta = extractNonThoughtText(rawParts, chunk.text);
        if (delta) {
          fullText += delta;
          if (!clientClosed && !res.writableEnded) {
            res.write(formatSseEvent({ type: 'delta', text: delta }));
          }
        }
        if (Array.isArray(rawParts) && rawParts.length > 0) {
          mergedParts = mergeStreamedModelParts(mergedParts, rawParts);
        } else if (delta) {
          mergedParts = mergeStreamedModelParts(mergedParts, [{ text: delta }]);
        }
        if (Array.isArray(chunk.functionCalls) && (!rawParts || rawParts.length === 0)) {
          for (const fc of chunk.functionCalls) {
            if (fc?.name) {
              fallbackFunctionCalls.push({
                name: fc.name,
                args: fc.args as Record<string, unknown> | undefined,
              });
            }
          }
        }
      };

      try {
        if (!firstChunk.done) {
          emitChunk(firstChunk.value);
        }
        while (!clientClosed) {
          const next = await iterator.next();
          if (next.done) break;
          emitChunk(next.value);
        }

        if (!clientClosed && !res.writableEnded) {
          const partCalls = mergedParts
            .filter((p) => p.functionCall?.name)
            .map((p) => ({
              name: p.functionCall!.name,
              args: p.functionCall!.args,
            }));
          const functionCalls = partCalls.length > 0 ? partCalls : fallbackFunctionCalls;
          res.write(
            formatSseEvent({
              type: 'done',
              text: fullText,
              functionCalls,
              modelContent:
                mergedParts.length > 0 ? { role: 'model', parts: mergedParts } : null,
              model: modelUsed,
            })
          );
          res.end();
        }
      } catch (streamErr) {
        if (!clientClosed && !res.writableEnded) {
          res.write(
            formatSseEvent({
              type: 'error',
              error: extractCleanGeminiError(streamErr),
              partial: fullText.length > 0,
              retryable: fullText.length === 0,
            })
          );
          res.end();
        }
      } finally {
        clearInterval(keepalive);
        await iterator.return?.(undefined).catch(() => undefined);
      }
    } catch (err) {
      if (clientClosed || res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      res.status(502).json({ error: extractCleanGeminiError(err) });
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
