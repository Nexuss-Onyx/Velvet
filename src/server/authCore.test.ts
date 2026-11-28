import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createOAuthStateToken,
  createSessionToken,
  isAllowedAppOrigin,
  isTrustedMutationRequest,
  parseCookieHeader,
  resolveOAuthOrigins,
  SESSION_COOKIE_NAME,
  verifyOAuthStateToken,
  verifySessionToken,
} from './authCore';

const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef';

test('session token signs, verifies, and rejects tampering or expiry', () => {
  const now = 1_700_000_000_000;
  const token = createSessionToken(
    {
      sub: 'google-123',
      email: 'student@example.com',
      name: 'Student',
      picture: null,
    },
    TEST_SECRET,
    now
  );

  const verified = verifySessionToken(token, TEST_SECRET, now + 60_000);
  assert.deepEqual(verified, {
    sub: 'google-123',
    email: 'student@example.com',
    name: 'Student',
    picture: null,
  });

  // Tamper signature
  const tampered = `${token.slice(0, -1)}x`;
  assert.equal(verifySessionToken(tampered, TEST_SECRET, now + 60_000), null);

  // Expired
  assert.equal(verifySessionToken(token, TEST_SECRET, now + 8 * 86400_000), null);
});

test('OAuth state validates redirect URI and rejects unknown origins', () => {
  const appUrl = 'https://ais-dev-test.run.app';
  const resolved = resolveOAuthOrigins('https://digital-lib.wasmer.app', appUrl);
  assert.equal(resolved.redirectUri, 'https://digital-lib.wasmer.app/auth/callback');

  const evil = resolveOAuthOrigins('https://evil.example.com', appUrl);
  assert.equal(evil.redirectUri, 'https://ais-dev-test.run.app/auth/callback');

  assert.equal(isAllowedAppOrigin('https://evil.example.com', appUrl), false);
  assert.equal(isAllowedAppOrigin('http://localhost:3000', appUrl), true);

  const now = 1_700_000_000_000;
  const state = createOAuthStateToken(resolved.redirectUri, resolved.origin, TEST_SECRET, now);
  const parsed = verifyOAuthStateToken(state, TEST_SECRET, appUrl, now + 1000);
  assert.equal(parsed?.redirectUri, 'https://digital-lib.wasmer.app/auth/callback');
  assert.equal(verifyOAuthStateToken(state, TEST_SECRET, appUrl, now + 20 * 60_000), null);
});

test('cookie headers include HttpOnly, Secure, SameSite=None, Partitioned', () => {
  const header = buildSessionCookieHeader('abc.def');
  assert.ok(header.includes('HttpOnly'));
  assert.ok(header.includes('Secure'));
  assert.ok(header.includes('SameSite=None'));
  assert.ok(header.includes('Partitioned'));

  const parsed = parseCookieHeader(`${SESSION_COOKIE_NAME}=abc.def; other=1`);
  assert.equal(parsed[SESSION_COOKIE_NAME], 'abc.def');

  const cleared = buildClearSessionCookieHeader();
  assert.ok(cleared.includes('Max-Age=0'));
  assert.ok(cleared.includes('SameSite=None'));
});

test('CSRF mutation check enforces Origin or X-Requested-With header', () => {
  assert.equal(
    isTrustedMutationRequest({
      origin: 'https://evil.example.com',
      host: 'digital-lib.wasmer.app',
    }),
    false
  );
  assert.equal(
    isTrustedMutationRequest({
      origin: 'https://digital-lib.wasmer.app',
      host: 'digital-lib.wasmer.app',
    }),
    true
  );
  assert.equal(
    isTrustedMutationRequest({
      xRequestedWith: 'Digital-Lib',
    }),
    true
  );
});

import {
  buildGoogleOAuthAuthorizeUrl,
  buildOAuthCallbackHtml,
} from './authCore';

test('buildGoogleOAuthAuthorizeUrl includes required OpenID params', () => {
  const url = buildGoogleOAuthAuthorizeUrl({
    clientId: 'client-123.apps.googleusercontent.com',
    redirectUri: 'https://digital-lib.wasmer.app/auth/callback',
    state: 'signed-state',
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://accounts.google.com');
  assert.equal(parsed.pathname, '/o/oauth2/v2/auth');
  assert.equal(parsed.searchParams.get('client_id'), 'client-123.apps.googleusercontent.com');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'https://digital-lib.wasmer.app/auth/callback');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.equal(parsed.searchParams.get('scope'), 'openid email profile');
  assert.equal(parsed.searchParams.get('state'), 'signed-state');
});

test('buildOAuthCallbackHtml escapes script tags and error HTML cleanly', () => {
  const html = buildOAuthCallbackHtml({
    ok: false,
    error: '<script>alert(1)</script>',
    targetOrigin: 'https://digital-lib.wasmer.app',
  });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('\\u003cscript\\u003ealert(1)\\u003c/script\\u003e'));
});

