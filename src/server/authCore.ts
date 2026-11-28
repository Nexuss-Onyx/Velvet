import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'dl_session';
export const DEFAULT_WASMER_ORIGIN = 'https://digital-lib.wasmer.app';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface SessionUser {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

export interface SessionPayload extends SessionUser {
  iat: number;
  exp: number;
}

export interface OAuthStatePayload {
  nonce: string;
  redirectUri: string;
  targetOrigin: string;
  exp: number;
}

export function getOrCreateSessionSecret(envSecret?: string): string {
  if (envSecret && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }
  const g = globalThis as unknown as { __DIGITAL_LIB_SESSION_SECRET__?: string };
  if (!g.__DIGITAL_LIB_SESSION_SECRET__) {
    g.__DIGITAL_LIB_SESSION_SECRET__ = crypto.randomBytes(32).toString('hex');
  }
  return g.__DIGITAL_LIB_SESSION_SECRET__;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): Buffer | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padLen = (4 - (input.length % 4)) % 4;
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(b64, 'base64');
}

export function signHmacToken(payload: unknown, secret: string): string {
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(encoded).digest()
  );
  return `${encoded}.${sig}`;
}

export function verifyHmacToken<T>(token: string, secret: string): T | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (sig.includes('.')) return null;

  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(encoded).digest()
  );

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  const decoded = base64UrlDecode(encoded);
  if (!decoded) return null;

  try {
    return JSON.parse(decoded.toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function createSessionToken(
  user: SessionUser,
  secret: string,
  nowMs = Date.now()
): string {
  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    sub: user.sub,
    email: user.email,
    name: user.name,
    picture: user.picture ?? null,
    iat,
    exp: iat + SESSION_TTL_SECONDS,
  };
  return signHmacToken(payload, secret);
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs = Date.now()
): SessionUser | null {
  const payload = verifyHmacToken<SessionPayload>(token, secret);
  if (!payload || typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
    return null;
  }
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= nowMs) {
    return null;
  }
  return {
    sub: payload.sub,
    email: payload.email,
    name: typeof payload.name === 'string' && payload.name ? payload.name : payload.email,
    picture: typeof payload.picture === 'string' ? payload.picture : null,
  };
}

export function normalizeAppOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isAllowedAppOrigin(origin: string, appUrlEnv?: string): boolean {
  const normalized = normalizeAppOrigin(origin);
  if (!normalized) return false;
  const parsed = new URL(normalized);
  const envOrigin = normalizeAppOrigin(appUrlEnv);

  if (envOrigin && normalized === envOrigin) {
    return true;
  }
  if (normalized === DEFAULT_WASMER_ORIGIN) {
    return true;
  }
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
}

export function resolveOAuthOrigins(
  requestedOrigin: string | undefined,
  appUrlEnv?: string
): { origin: string; redirectUri: string } {
  const fallback =
    normalizeAppOrigin(appUrlEnv) ||
    DEFAULT_WASMER_ORIGIN;

  const candidate = normalizeAppOrigin(requestedOrigin);
  const safeOrigin =
    candidate && isAllowedAppOrigin(candidate, appUrlEnv) ? candidate : fallback;

  return {
    origin: safeOrigin,
    redirectUri: `${safeOrigin}/auth/callback`,
  };
}

export function createOAuthStateToken(
  redirectUri: string,
  targetOrigin: string,
  secret: string,
  nowMs = Date.now()
): string {
  const payload: OAuthStatePayload = {
    nonce: crypto.randomBytes(16).toString('hex'),
    redirectUri,
    targetOrigin,
    exp: nowMs + OAUTH_STATE_TTL_MS,
  };
  return signHmacToken(payload, secret);
}

export function verifyOAuthStateToken(
  token: string,
  secret: string,
  appUrlEnv?: string,
  nowMs = Date.now()
): OAuthStatePayload | null {
  const payload = verifyHmacToken<OAuthStatePayload>(token, secret);
  if (!payload || typeof payload.exp !== 'number' || payload.exp <= nowMs) {
    return null;
  }
  if (
    typeof payload.redirectUri !== 'string' ||
    typeof payload.targetOrigin !== 'string' ||
    !isAllowedAppOrigin(payload.targetOrigin, appUrlEnv)
  ) {
    return null;
  }
  if (payload.redirectUri !== `${payload.targetOrigin}/auth/callback`) {
    return null;
  }
  return payload;
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function buildSessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(
    token
  )}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`;
}

export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
}

export function isTrustedMutationRequest(params: {
  origin?: string;
  host?: string;
  forwardedHost?: string;
  xRequestedWith?: string;
  appUrlEnv?: string;
}): boolean {
  if (params.xRequestedWith && params.xRequestedWith.toLowerCase() === 'digital-lib') {
    return true;
  }
  if (params.origin) {
    const normalized = normalizeAppOrigin(params.origin);
    if (!normalized) return false;
    const originHost = new URL(normalized).host;
    const expectedHost = (params.forwardedHost || params.host || '').split(',')[0].trim();
    if (expectedHost && originHost === expectedHost) {
      return true;
    }
    if (isAllowedAppOrigin(normalized, params.appUrlEnv)) {
      return true;
    }
  }
  return false;
}

export function buildGoogleOAuthAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const qs = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: params.state,
    prompt: 'select_account',
    access_type: 'online',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

export function buildOAuthCallbackHtml(params: {
  ok: boolean;
  user?: SessionUser | null;
  error?: string;
  targetOrigin: string;
}): string {
  const payload = params.ok
    ? { type: 'OAUTH_AUTH_SUCCESS', user: params.user ?? null }
    : { type: 'OAUTH_AUTH_ERROR', error: params.error || 'Authentication failed' };

  const title = params.ok ? 'Signed in to Digital-Lib' : 'Sign-in could not complete';
  const heading = params.ok
    ? 'Signed in cleanly.'
    : escapeHtml(params.error || 'Authentication failed.');
  const subtext = params.ok
    ? 'You can close this window if it does not close automatically.'
    : 'Close this window and try again.';

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #ffffff; color: #18181b; }
      .card { max-width: 360px; padding: 24px; border: 1px solid #e4e4e7; border-radius: 14px; text-align: center; }
      h1 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
      p { margin: 0; font-size: 13px; color: #71717a; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${heading}</h1>
      <p>${escapeHtml(subtext)}</p>
    </div>
    <script>
      (function () {
        var msg = ${safeJsonForInlineScript(payload)};
        var target = ${safeJsonForInlineScript(params.targetOrigin)};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(msg, target);
            window.close();
            return;
          }
        } catch (e) {}
        if (msg.type === 'OAUTH_AUTH_SUCCESS') {
          window.location.replace('/');
        }
      })();
    </script>
  </body>
</html>`;
}

