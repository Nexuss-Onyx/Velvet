const GITHUB_OWNER = 'ethcocoders';
const GITHUB_REPO = 'Digital-Library';
const GITHUB_BRANCH = 'main';
const SYSTEM_PREFIX = 'Source/System/';
const BLOCK_SIZE = 65536;
const MAX_CACHE_BLOCKS = 256; // 16 MB edge worker block cache

const SEED_SYSTEM_MAP = {
  'Grade 1': ['Amharic.pdf', 'English.pdf', 'Environmental Science.pdf', 'Mathematics.pdf', 'Performing and Visual Arts.pdf'],
  'Grade 2': ['Amharic.pdf', 'English.pdf', 'Environmental Science.pdf', 'Health and Physical Education.pdf', 'Mathematics.pdf', 'Performing and Visual Arts.pdf'],
  'Grade 3': ['Amharic.pdf', 'English.pdf', 'Environmental Science.pdf', 'Mathematics.pdf', 'Performing and Visual Arts.pdf'],
  'Grade 4': ['Amharic.pdf', 'English.pdf', 'Environmental Science.pdf', 'Mathematics.pdf', 'Performing and Visual Arts.pdf'],
  'Grade 5': ['Amharic.pdf', 'English.pdf', 'Environmental Science.pdf', 'Mathematics.pdf', 'Performing and Visual Arts.pdf'],
  'Grade 6': ['Amharic.pdf', 'English.pdf', 'Environmental Science.pdf', 'Mathematics.pdf', 'Performing and Visual Arts.pdf'],
  'Grade 7': ['Amharic.pdf', 'Career and Technical Education.pdf', 'Citizenship Education.pdf', 'English.pdf', 'General Science.pdf', 'Information Technology.pdf', 'Mathematics.pdf', 'Performing and Visual Arts.pdf', 'Social Studies.pdf'],
  'Grade 8': ['Amharic.pdf', 'Career and Technical Education.pdf', 'Citizenship Education.pdf', 'English.pdf', 'General Science.pdf', 'Information Technology.pdf', 'Performing and Visual Arts.pdf', 'Social Studies.pdf'],
  'Grade 9': ['Amharic.pdf', 'Biology.pdf', 'Chemistry.pdf', 'Citizenship Education.pdf', 'Economics.pdf', 'English.pdf', 'Geography.pdf', 'Health and Physical Education.pdf', 'History.pdf', 'Information Technology.pdf', 'Mathematics.pdf', 'Physics.pdf'],
  'Grade 10': ['Amharic.pdf', 'Biology.pdf', 'Chemistry.pdf', 'Citizenship Education.pdf', 'Economics.pdf', 'English.pdf', 'Geography.pdf', 'Health and Physical Education.pdf', 'History.pdf', 'Information Technology.pdf', 'Mathematics.pdf', 'Physics.pdf'],
  'Grade 11': ['Agriculture.pdf', 'Amharic.pdf', 'Biology.pdf', 'Chemistry.pdf', 'Economics.pdf', 'English.pdf', 'Geography.pdf', 'History.pdf', 'Information Technology.pdf', 'Mathematics.pdf', 'Physics.pdf'],
  'Grade 12': ['Agriculture.pdf', 'Amharic.pdf', 'Biology.pdf', 'Chemistry.pdf', 'Economics.pdf', 'English.pdf', 'Geography.pdf', 'History.pdf', 'Information Technology.pdf', 'Mathematics.pdf', 'Physics.pdf'],
};

const MIME_TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  wasm: 'application/wasm',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  pfb: 'application/octet-stream',
  bcmap: 'application/octet-stream',
  icc: 'application/vnd.iccprofile',
  properties: 'text/plain; charset=utf-8',
};

const blockCache = new Map(); // key -> Uint8Array (LRU via Map insertion order)
const metaCache = new Map();
let catalogCache = null;

function parseGradeNumber(grade) {
  const m = grade.match(/(\d+)/);
  return m ? Number.parseInt(m[1], 10) : 999;
}

function isValidLibraryPath(repoPath) {
  if (!repoPath || typeof repoPath !== 'string') return false;
  if (!repoPath.startsWith(SYSTEM_PREFIX)) return false;
  if (!repoPath.toLowerCase().endsWith('.pdf')) return false;
  if (repoPath.includes('..') || repoPath.includes('\\') || repoPath.includes('\0')) return false;
  const parts = repoPath.slice(SYSTEM_PREFIX.length).split('/');
  if (parts.length !== 2) return false;
  if (!/^Grade \d{1,2}$/.test(parts[0])) return false;
  if (!/^[A-Za-z0-9 .,'()&-]+\.pdf$/i.test(parts[1])) return false;
  return true;
}

function buildLfsMediaUrl(repoPath) {
  const encoded = repoPath.split('/').map((s) => encodeURIComponent(s)).join('/');
  return `https://media.githubusercontent.com/media/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${encoded}`;
}

function buildCatalogFromPaths(paths) {
  const gradeMap = new Map();
  for (const repoPath of paths) {
    if (!isValidLibraryPath(repoPath)) continue;
    const [grade, fileName] = repoPath.slice(SYSTEM_PREFIX.length).split('/');
    const gradeNumber = parseGradeNumber(grade);
    const entry = {
      id: repoPath,
      title: fileName.replace(/\.pdf$/i, '').trim(),
      fileName,
      path: repoPath,
      grade,
      gradeNumber,
    };
    const list = gradeMap.get(grade);
    if (list) {
      if (!list.some((x) => x.path === entry.path)) list.push(entry);
    } else {
      gradeMap.set(grade, [entry]);
    }
  }
  return Array.from(gradeMap.entries())
    .map(([grade, subjects]) => ({
      grade,
      gradeNumber: parseGradeNumber(grade),
      subjects: [...subjects].sort((a, b) => a.title.localeCompare(b.title)),
    }))
    .sort((a, b) => a.gradeNumber - b.gradeNumber || a.grade.localeCompare(b.grade));
}

function getSeedCatalog() {
  const paths = [];
  for (const [grade, files] of Object.entries(SEED_SYSTEM_MAP)) {
    for (const f of files) paths.push(`${SYSTEM_PREFIX}${grade}/${f}`);
  }
  return buildCatalogFromPaths(paths);
}

async function resolveCatalog() {
  const now = Date.now();
  if (catalogCache && catalogCache.expiresAt > now) return catalogCache.data;
  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees/${GITHUB_BRANCH}?recursive=1`,
      { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Digital-Lib/1.0' } }
    );
    if (res.ok) {
      const json = await res.json();
      const paths = (json.tree || [])
        .filter((x) => x.type === 'blob' && typeof x.path === 'string' && x.path.startsWith(SYSTEM_PREFIX) && x.path.toLowerCase().endsWith('.pdf'))
        .map((x) => x.path);
      if (paths.length > 0) {
        const built = buildCatalogFromPaths(paths);
        catalogCache = { data: built, expiresAt: now + 600000 };
        return built;
      }
    }
  } catch {
    // Fallback cleanly
  }
  const seed = getSeedCatalog();
  catalogCache = { data: seed, expiresAt: now + 60000 };
  return seed;
}

async function resolvePdfMeta(repoPath) {
  const now = Date.now();
  const cached = metaCache.get(repoPath);
  if (cached && cached.expiresAt > now) return cached;

  const mediaUrl = buildLfsMediaUrl(repoPath);
  const headRes = await fetch(mediaUrl, {
    method: 'HEAD',
    redirect: 'follow',
    headers: { 'User-Agent': 'Digital-Lib/1.0' },
  });
  if (!headRes.ok) throw new Error(`HEAD ${headRes.status}`);
  const size = Number.parseInt(headRes.headers.get('content-length') || '0', 10);
  if (!Number.isFinite(size) || size <= 0) throw new Error('Invalid size');

  const entry = {
    size,
    etag: headRes.headers.get('etag') || `"${size}"`,
    resolvedUrl: headRes.url || mediaUrl,
    expiresAt: now + 600000,
  };
  metaCache.set(repoPath, entry);
  return entry;
}

function getCachedBlock(key) {
  const val = blockCache.get(key);
  if (!val) return null;
  blockCache.delete(key);
  blockCache.set(key, val);
  return val;
}

function putCachedBlock(key, data) {
  if (blockCache.has(key)) blockCache.delete(key);
  blockCache.set(key, data);
  while (blockCache.size > MAX_CACHE_BLOCKS) {
    const oldestKey = blockCache.keys().next().value;
    blockCache.delete(oldestKey);
  }
}

async function fetchBlock(repoPath, resolvedUrl, blockId, totalSize) {
  const key = `${repoPath}::${blockId}`;
  const hit = getCachedBlock(key);
  if (hit) return hit;

  const start = blockId * BLOCK_SIZE;
  const end = Math.min(totalSize - 1, start + BLOCK_SIZE - 1);
  const res = await fetch(resolvedUrl, {
    redirect: 'follow',
    headers: { Range: `bytes=${start}-${end}`, 'User-Agent': 'Digital-Lib/1.0' },
  });
  if (!res.ok && res.status !== 206) throw new Error(`Range ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  putCachedBlock(key, bytes);
  return bytes;
}

function parseByteRange(headerValue, totalSize) {
  if (!headerValue || !headerValue.startsWith('bytes=')) return null;
  const spec = headerValue.slice(6).split(',')[0].trim();
  const [rawStart, rawEnd] = spec.split('-');
  if (rawStart === '' && rawEnd !== '') {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    return { start: Math.max(0, totalSize - suffixLen), end: totalSize - 1 };
  }
  const start = Number.parseInt(rawStart, 10);
  const end = rawEnd === '' ? totalSize - 1 : Number.parseInt(rawEnd, 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= totalSize) return null;
  return { start, end: Math.min(totalSize - 1, end) };
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}

const decodedStaticCache = new Map();

function decodeBase64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function serveStaticFile(pathname) {
  let cleanPath = decodeURIComponent(pathname);
  if (cleanPath.includes('..') || cleanPath.includes('\0')) {
    return new Response('Forbidden', { status: 403 });
  }
  if (cleanPath === '/') cleanPath = '/index.html';

  const bundleMap = globalThis.__STATIC_FILES__;
  if (bundleMap) {
    let targetPath = cleanPath;
    if (!bundleMap[targetPath]) {
      if (!cleanPath.includes('.') && bundleMap['/index.html']) {
        targetPath = '/index.html';
      } else {
        return new Response('Not Found', { status: 404 });
      }
    }

    let bytes = decodedStaticCache.get(targetPath);
    if (!bytes) {
      bytes = decodeBase64ToUint8Array(bundleMap[targetPath]);
      decodedStaticCache.set(targetPath, bytes);
    }

    const ext = targetPath.split('.').pop()?.toLowerCase() || '';
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl =
      targetPath === '/index.html' ? 'no-cache' : 'public, max-age=604800, immutable';

    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
      },
    });
  }

  return new Response('Not Found', { status: 404 });
}

function noStoreJson(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

const SESSION_COOKIE_NAME = 'dl_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_WASMER_ORIGIN = 'https://digital-lib.wasmer.app';

function getEdgeEnv(name) {
  return (globalThis.process?.env?.[name] || '').trim();
}

function getEdgeSessionSecret() {
  const configured = getEdgeEnv('SESSION_SECRET');
  if (configured.length >= 16) return configured;
  if (!globalThis.__DIGITAL_LIB_EDGE_SECRET__) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    globalThis.__DIGITAL_LIB_EDGE_SECRET__ = Array.from(bytes, (b) =>
      b.toString(16).padStart(2, '0')
    ).join('');
  }
  return globalThis.__DIGITAL_LIB_EDGE_SECRET__;
}

function b64UrlEncodeBytes(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlDecodeBytes(str) {
  if (!str || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padLen = (4 - (str.length % 4)) % 4;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function importEdgeHmacKey(secret, usage) {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usage
  );
}

async function signEdgeToken(payload, secret) {
  const enc = new TextEncoder();
  const encoded = b64UrlEncodeBytes(enc.encode(JSON.stringify(payload)));
  const key = await importEdgeHmacKey(secret, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(encoded));
  return `${encoded}.${b64UrlEncodeBytes(new Uint8Array(sig))}`;
}

async function verifyEdgeToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;
  const encoded = token.slice(0, dotIdx);
  const sigStr = token.slice(dotIdx + 1);
  if (sigStr.includes('.')) return null;
  const sigBytes = b64UrlDecodeBytes(sigStr);
  const payloadBytes = b64UrlDecodeBytes(encoded);
  if (!sigBytes || !payloadBytes) return null;
  try {
    const key = await importEdgeHmacKey(secret, ['verify']);
    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(encoded));
    if (!ok) return null;
    return JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }
}

function parseEdgeCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isAllowedEdgeOrigin(rawOrigin) {
  if (!rawOrigin) return false;
  try {
    const parsed = new URL(rawOrigin);
    const appOrigin = getEdgeEnv('APP_URL');
    if (appOrigin && parsed.origin === new URL(appOrigin).origin) return true;
    if (parsed.origin === DEFAULT_WASMER_ORIGIN) return true;
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.wasmer.app'))
    ) {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function resolveEdgeOrigins(requestedOrigin, fallbackUrl) {
  const appEnv = getEdgeEnv('APP_URL');
  const fallback =
    (appEnv && isAllowedEdgeOrigin(appEnv) ? new URL(appEnv).origin : null) ||
    (fallbackUrl && isAllowedEdgeOrigin(fallbackUrl) ? new URL(fallbackUrl).origin : null) ||
    DEFAULT_WASMER_ORIGIN;
  let safeOrigin = fallback;
  if (requestedOrigin && isAllowedEdgeOrigin(requestedOrigin)) {
    safeOrigin = new URL(requestedOrigin).origin;
  }
  return { origin: safeOrigin, redirectUri: `${safeOrigin}/auth/callback` };
}

function escapeEdgeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeEdgeJson(val) {
  return JSON.stringify(val).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function buildEdgeCallbackHtml({ ok, user = null, error = '', targetOrigin }) {
  const msg = ok ? { type: 'OAUTH_AUTH_SUCCESS', user } : { type: 'OAUTH_AUTH_ERROR', error: error || 'Authentication failed' };
  const title = ok ? 'Signed in to Digital-Lib' : 'Sign-in could not complete';
  const heading = ok ? 'Signed in cleanly.' : escapeEdgeHtml(error || 'Authentication failed.');
  const sub = ok ? 'You can close this window if it does not close automatically.' : 'Close this window and try again.';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeEdgeHtml(title)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#fff;color:#18181b}.card{max-width:360px;padding:24px;border:1px solid #e4e4e7;border-radius:14px;text-align:center}h1{margin:0 0 8px;font-size:16px;font-weight:600}p{margin:0;font-size:13px;color:#71717a;line-height:1.5}</style></head><body><div class="card"><h1>${heading}</h1><p>${escapeEdgeHtml(sub)}</p></div><script>(function(){var m=${safeEdgeJson(msg)};var t=${safeEdgeJson(targetOrigin)};try{if(window.opener&&!window.opener.closed){window.opener.postMessage(m,t);window.close();return}}catch(e){}if(m.type==='OAUTH_AUTH_SUCCESS'){window.location.replace('/')}})();</script></body></html>`;
}

async function getEdgeAuthenticatedUser(request) {
  const cookies = parseEdgeCookies(request.headers.get('cookie'));
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  const payload = await verifyEdgeToken(token, getEdgeSessionSecret());
  if (!payload || typeof payload.sub !== 'string' || typeof payload.email !== 'string') return null;
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null;
  return {
    sub: payload.sub,
    email: payload.email,
    name: typeof payload.name === 'string' && payload.name ? payload.name : payload.email,
    picture: typeof payload.picture === 'string' ? payload.picture : null,
  };
}

function isTrustedEdgeMutation(request, url) {
  const xrw = request.headers.get('x-requested-with') || '';
  if (xrw.toLowerCase() === 'digital-lib') return true;
  const origin = request.headers.get('origin') || '';
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === url.host || isAllowedEdgeOrigin(origin)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function handleRequest(request) {
  const url = new URL(request.url);
  const { pathname, searchParams } = url;

  if (pathname === '/api/auth/session') {
    const user = await getEdgeAuthenticatedUser(request);
    const clientId = getEdgeEnv('GOOGLE_CLIENT_ID');
    const clientSecret = getEdgeEnv('GOOGLE_CLIENT_SECRET');
    const { redirectUri } = resolveEdgeOrigins(
      searchParams.get('origin') || request.headers.get('origin') || url.origin,
      url.origin
    );
    return noStoreJson({
      user,
      oauthConfigured: Boolean(clientId && clientSecret),
      cloudAvailable: false,
      redirectUri,
    });
  }

  if (pathname === '/api/auth/url') {
    const clientId = getEdgeEnv('GOOGLE_CLIENT_ID');
    const clientSecret = getEdgeEnv('GOOGLE_CLIENT_SECRET');
    const { origin, redirectUri } = resolveEdgeOrigins(
      searchParams.get('origin') || request.headers.get('origin') || url.origin,
      url.origin
    );
    if (!clientId || !clientSecret) {
      return noStoreJson({ configured: false, redirectUri });
    }
    const nonce = b64UrlEncodeBytes(crypto.getRandomValues(new Uint8Array(16)));
    const state = await signEdgeToken(
      { nonce, redirectUri, targetOrigin: origin, exp: Date.now() + OAUTH_STATE_TTL_MS },
      getEdgeSessionSecret()
    );
    const qs = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
      access_type: 'online',
    });
    return noStoreJson({
      configured: true,
      url: `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`,
      redirectUri,
    });
  }

  if (pathname === '/auth/callback' || pathname === '/auth/callback/') {
    const { origin: fallbackOrigin } = resolveEdgeOrigins(url.origin, url.origin);
    const clientId = getEdgeEnv('GOOGLE_CLIENT_ID');
    const clientSecret = getEdgeEnv('GOOGLE_CLIENT_SECRET');
    if (!clientId || !clientSecret) {
      return new Response(
        buildEdgeCallbackHtml({ ok: false, error: 'Google OAuth is not configured on the server.', targetOrigin: fallbackOrigin }),
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }

    const oauthError = searchParams.get('error') || '';
    const rawState = searchParams.get('state') || '';
    const parsedState = await verifyEdgeToken(rawState, getEdgeSessionSecret());
    const validState =
      parsedState &&
      typeof parsedState.exp === 'number' &&
      parsedState.exp > Date.now() &&
      typeof parsedState.targetOrigin === 'string' &&
      isAllowedEdgeOrigin(parsedState.targetOrigin) &&
      parsedState.redirectUri === `${parsedState.targetOrigin}/auth/callback`
        ? parsedState
        : null;
    const targetOrigin = validState?.targetOrigin || fallbackOrigin;

    if (oauthError) {
      return new Response(
        buildEdgeCallbackHtml({
          ok: false,
          error: oauthError === 'access_denied' ? 'Sign-in was canceled.' : `Sign-in failed (${oauthError}).`,
          targetOrigin,
        }),
        { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }

    const code = searchParams.get('code') || '';
    if (!code || !validState) {
      return new Response(
        buildEdgeCallbackHtml({ ok: false, error: 'Invalid or expired sign-in state.', targetOrigin }),
        { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }

    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: validState.redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
      });
      if (!tokenRes.ok) throw new Error(`Token exchange failed (${tokenRes.status})`);
      const tokenJson = await tokenRes.json();
      if (!tokenJson.access_token) throw new Error('Missing access token');

      const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (!profileRes.ok) throw new Error(`Profile lookup failed (${profileRes.status})`);
      const profile = await profileRes.json();
      if (!profile.sub || !profile.email || profile.email_verified === false) {
        throw new Error('Google account email could not be verified.');
      }

      const sessionUser = {
        sub: String(profile.sub),
        email: String(profile.email),
        name: typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : String(profile.email),
        picture: typeof profile.picture === 'string' ? profile.picture : null,
      };
      const iat = Math.floor(Date.now() / 1000);
      const sessionToken = await signEdgeToken(
        { ...sessionUser, iat, exp: iat + SESSION_TTL_SECONDS },
        getEdgeSessionSecret()
      );
      const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`;
      return new Response(
        buildEdgeCallbackHtml({ ok: true, user: sessionUser, targetOrigin: validState.targetOrigin }),
        {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Set-Cookie': cookieHeader,
          },
        }
      );
    } catch (err) {
      return new Response(
        buildEdgeCallbackHtml({ ok: false, error: err instanceof Error ? err.message : 'Google sign-in failed.', targetOrigin }),
        { status: 502, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }
  }

  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    if (!isTrustedEdgeMutation(request, url)) {
      return noStoreJson({ error: 'Untrusted request origin' }, 403);
    }
    return noStoreJson(
      { ok: true },
      200,
      {
        'Set-Cookie': `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`,
      }
    );
  }

  if (pathname === '/api/chats' && request.method === 'GET') {
    const user = await getEdgeAuthenticatedUser(request);
    if (!user) return noStoreJson({ error: 'Authentication required' }, 401);
    return noStoreJson({ cloudAvailable: false, threads: [] });
  }

  if (pathname === '/api/chats/sync' && request.method === 'POST') {
    if (!isTrustedEdgeMutation(request, url)) return noStoreJson({ error: 'Untrusted request origin' }, 403);
    const user = await getEdgeAuthenticatedUser(request);
    if (!user) return noStoreJson({ error: 'Authentication required' }, 401);
    return noStoreJson({ cloudAvailable: false, threads: [] });
  }

  if (pathname.startsWith('/api/chats/') && request.method === 'DELETE') {
    if (!isTrustedEdgeMutation(request, url)) return noStoreJson({ error: 'Untrusted request origin' }, 403);
    const user = await getEdgeAuthenticatedUser(request);
    if (!user) return noStoreJson({ error: 'Authentication required' }, 401);
    return noStoreJson({ ok: true, cloudAvailable: false });
  }

  if (pathname === '/api/catalog') {
    const grades = await resolveCatalog();
    return jsonResponse({ grades });
  }

  if (pathname === '/api/pdf/meta') {
    const repoPath = searchParams.get('path') || '';
    if (!isValidLibraryPath(repoPath)) return jsonResponse({ error: 'Invalid path' }, 400);
    try {
      const meta = await resolvePdfMeta(repoPath);
      return jsonResponse({
        size: meta.size,
        etag: meta.etag,
        acceptRanges: true,
        blockSize: BLOCK_SIZE,
      });
    } catch {
      return jsonResponse({ error: 'Upstream metadata unavailable' }, 502);
    }
  }

  if (pathname === '/api/pdf/range') {
    const repoPath = searchParams.get('path') || '';
    if (!isValidLibraryPath(repoPath)) return jsonResponse({ error: 'Invalid path' }, 400);
    try {
      const meta = await resolvePdfMeta(repoPath);
      const isDownload = searchParams.get('download') === '1';

      if (isDownload && !request.headers.get('range')) {
        const upstream = await fetch(meta.resolvedUrl, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Digital-Lib/1.0' },
        });
        if (!upstream.ok) return new Response('Upstream error', { status: 502 });
        const fileName = repoPath.split('/').pop().replace(/"/g, '');
        return new Response(upstream.body, {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${fileName}"`,
            'Content-Length': String(meta.size),
          },
        });
      }

      const parsed = parseByteRange(request.headers.get('range'), meta.size);
      if (!parsed) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${meta.size}` },
        });
      }

      const { start, end } = parsed;
      const firstBlock = Math.floor(start / BLOCK_SIZE);
      const lastBlock = Math.floor(end / BLOCK_SIZE);
      const blocks = await Promise.all(
        Array.from({ length: lastBlock - firstBlock + 1 }, (_, i) =>
          fetchBlock(repoPath, meta.resolvedUrl, firstBlock + i, meta.size)
        )
      );

      const out = new Uint8Array(end - start + 1);
      let writePos = 0;
      for (let i = 0; i < blocks.length; i++) {
        const blockId = firstBlock + i;
        const blockStart = blockId * BLOCK_SIZE;
        const blockData = blocks[i];
        const sliceStart = Math.max(0, start - blockStart);
        const sliceEnd = Math.min(blockData.byteLength, end - blockStart + 1);
        if (sliceEnd > sliceStart) {
          out.set(blockData.subarray(sliceStart, sliceEnd), writePos);
          writePos += sliceEnd - sliceStart;
        }
      }

      return new Response(out, {
        status: 206,
        headers: {
          'Content-Type': 'application/pdf',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${meta.size}`,
          'Content-Length': String(out.byteLength),
          'Cache-Control': 'public, max-age=300',
        },
      });
    } catch {
      return jsonResponse({ error: 'Upstream range fetch failed' }, 502);
    }
  }

  if (pathname === '/api/agent' && request.method === 'POST') {
    const apiKey = globalThis.process?.env?.GEMINI_API_KEY || '';
    if (!apiKey) {
      return jsonResponse({ error: 'GEMINI_API_KEY is not configured on the server.' }, 503);
    }
    try {
      const body = await request.json();
      if (!body || !Array.isArray(body.contents) || body.contents.length === 0) {
        return jsonResponse({ error: 'Invalid agent request payload.' }, 400);
      }

      const wantsStream =
        body.stream === true ||
        (request.headers.get('accept') || '').includes('text/event-stream');

      const EDGE_MODELS = [
        { id: 'gemini-3.5-flash-lite', supportsThinking: true, thinkingLow: false },
        { id: 'gemini-3.1-flash-lite', supportsThinking: true, thinkingLow: false },
        { id: 'gemini-4-hydrogen', supportsThinking: true, thinkingLow: true },
        { id: 'gemini-3.8-flash', supportsThinking: true, thinkingLow: false },
        { id: 'gemini-3.6-flash', supportsThinking: true, thinkingLow: false },
        { id: 'gemini-3-flash-preview', supportsThinking: true, thinkingLow: false },
        { id: 'gemini-2.5-flash-lite', supportsThinking: false, thinkingLow: false },
        { id: 'gemini-2.5-flash', supportsThinking: false, thinkingLow: false },
      ];

      const sanitizeEdgeContents = (contents, supportsThinking) => {
        if (supportsThinking) return contents;
        return contents.map((item) => {
          if (!item || !Array.isArray(item.parts)) return item;
          const parts = item.parts
            .filter((p) => !p?.thought)
            .map((p) => {
              if (!p || !('thoughtSignature' in p)) return p;
              const { thoughtSignature: _ignored, ...rest } = p;
              return rest;
            });
          return { ...item, parts: parts.length > 0 ? parts : [{ text: ' ' }] };
        });
      };

      const buildGeminiBody = (spec) => {
        const b = {
          contents: sanitizeEdgeContents(body.contents, spec.supportsThinking),
        };
        if (spec.thinkingLow) {
          b.generationConfig = { thinkingConfig: { thinkingLevel: 'LOW' } };
        }
        if (typeof body.systemInstruction === 'string' && body.systemInstruction) {
          b.systemInstruction = { parts: [{ text: body.systemInstruction }] };
        }
        if (Array.isArray(body.tools) && body.tools.length > 0) {
          b.tools = [{ functionDeclarations: body.tools }];
        }
        return b;
      };

      const mergeEdgeParts = (acc, incoming) => {
        const next = [...acc];
        for (const p of incoming) {
          if (!p || typeof p !== 'object') continue;
          const prev = next[next.length - 1];
          const isPlain = typeof p.text === 'string' && !p.thought && !p.thoughtSignature && !p.functionCall && !p.inlineData;
          const prevPlain = prev && typeof prev.text === 'string' && !prev.thought && !prev.thoughtSignature && !prev.functionCall && !prev.inlineData;
          if (isPlain && prevPlain) {
            prev.text += p.text;
            continue;
          }
          next.push({ ...p });
        }
        return next;
      };

      const edgeCooldowns = (globalThis.__EDGE_MODEL_COOLDOWNS__ ??= new Map());
      const now = Date.now();
      const ordered = [
        ...EDGE_MODELS.filter((m) => (edgeCooldowns.get(m.id) || 0) <= now),
        ...EDGE_MODELS.filter((m) => (edgeCooldowns.get(m.id) || 0) > now).sort(
          (a, b) => (edgeCooldowns.get(a.id) || 0) - (edgeCooldowns.get(b.id) || 0)
        ),
      ];

      let data = null;
      let upstreamOk = false;
      let upstreamStatus = 502;
      let activeUpstream = null;
      let activeSpec = null;

      for (let attempt = 0; attempt < ordered.length; attempt++) {
        const spec = ordered[attempt];
        const endpoint = wantsStream
          ? `https://generativelanguage.googleapis.com/v1beta/models/${spec.id}:streamGenerateContent?alt=sse`
          : `https://generativelanguage.googleapis.com/v1beta/models/${spec.id}:generateContent`;

        const upstream = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(buildGeminiBody(spec)),
        });

        upstreamStatus = upstream.status;
        if (upstream.ok) {
          edgeCooldowns.delete(spec.id);
          upstreamOk = true;
          activeSpec = spec;
          if (wantsStream && upstream.body) {
            activeUpstream = upstream;
            break;
          }
          data = await upstream.json();
          break;
        }

        data = await upstream.json().catch(() => null);
        const errMsg = data?.error?.message || '';
        const isAuthError =
          upstream.status === 401 ||
          upstream.status === 403 ||
          /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(errMsg);
        if (isAuthError) break;

        const isDaily = /per[\s_-]*day|daily|rpd|requestsperday/i.test(errMsg);
        const cooldownMs =
          upstream.status === 429
            ? isDaily
              ? 15 * 60_000
              : 62_000
            : upstream.status === 404
              ? 5 * 60_000
              : 15_000;
        edgeCooldowns.set(spec.id, Date.now() + cooldownMs);

        if (attempt === ordered.length - 1) break;
      }

      if (!upstreamOk) {
        return jsonResponse({ error: data?.error?.message || `Upstream error (${upstreamStatus})` }, 502);
      }

      if (wantsStream && activeUpstream?.body) {
        const reader = activeUpstream.body.getReader();
        const decoder = new TextDecoder('utf-8');
        const encoder = new TextEncoder();
        const usedModelId = activeSpec?.id || '';

        const stream = new ReadableStream({
          async start(controller) {
            let sseBuf = '';
            let fullText = '';
            let mergedParts = [];

            const handleSseBlock = (block) => {
              const lines = block.split('\n');
              const dataLines = [];
              for (const line of lines) {
                if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
              }
              if (dataLines.length === 0) return;
              const rawJson = dataLines.join('\n').trim();
              if (!rawJson || rawJson === '[DONE]') return;
              try {
                const chunk = JSON.parse(rawJson);
                const parts = chunk?.candidates?.[0]?.content?.parts;
                if (Array.isArray(parts)) {
                  const delta = parts
                    .filter((p) => typeof p?.text === 'string' && !p.thought)
                    .map((p) => p.text)
                    .join('');
                  if (delta) {
                    fullText += delta;
                    controller.enqueue(
                      encoder.encode(`data: ${JSON.stringify({ type: 'delta', text: delta })}\n\n`)
                    );
                  }
                  mergedParts = mergeEdgeParts(mergedParts, parts);
                }
              } catch {
                // Ignore incomplete frame
              }
            };

            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                sseBuf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
                const blocks = sseBuf.split('\n\n');
                sseBuf = blocks.pop() || '';
                for (const block of blocks) {
                  if (block.trim()) handleSseBlock(block);
                }
              }
              sseBuf += decoder.decode();
              if (sseBuf.trim()) handleSseBlock(sseBuf);

              const functionCalls = mergedParts
                .filter((p) => p.functionCall)
                .map((p) => p.functionCall);

              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    type: 'done',
                    text: fullText,
                    functionCalls,
                    modelContent: mergedParts.length > 0 ? { role: 'model', parts: mergedParts } : null,
                    model: usedModelId,
                  })}\n\n`
                )
              );
              controller.close();
            } catch (err) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    type: 'error',
                    error: err instanceof Error ? err.message : 'Stream error',
                    partial: fullText.length > 0,
                  })}\n\n`
                )
              );
              controller.close();
            }
          },
          cancel() {
            void reader.cancel().catch(() => undefined);
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
          },
        });
      }

      const content = data?.candidates?.[0]?.content ?? null;
      const parts = Array.isArray(content?.parts) ? content.parts : [];
      const text = parts
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('');
      const functionCalls = parts
        .filter((p) => p.functionCall)
        .map((p) => p.functionCall);

      return new Response(
        JSON.stringify({
          text,
          functionCalls,
          modelContent: content,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }
      );
    } catch {
      return jsonResponse({ error: 'Agent request failed' }, 502);
    }
  }

  return serveStaticFile(pathname);
}

addEventListener('fetch', (event) => {
  event.respondWith(handleRequest(event.request));
});
