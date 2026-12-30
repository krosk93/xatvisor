import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_COOKIE,
  createAuth,
  createLoginLimiter,
  parseCookies,
} from '../src/auth.js';

function makeConfig(overrides = {}) {
  return {
    password: 'contrasenya-de-prova',
    sessionSecret: 'secret-de-prova-0123456789abcdef0123456789abcdef',
    sessionTtlMs: 60_000,
    cookieSecure: 'auto',
    ...overrides,
  };
}

test('verifyPassword accepts only the configured password', () => {
  const auth = createAuth(makeConfig());
  assert.equal(auth.verifyPassword('contrasenya-de-prova'), true);
  assert.equal(auth.verifyPassword('contrasenya-de-prova '), false);
  assert.equal(auth.verifyPassword(''), false);
  assert.equal(auth.verifyPassword(null), false);
  assert.equal(auth.verifyPassword(12345), false);
  assert.equal(auth.verifyPassword('x'.repeat(2000)), false);
});

test('session tokens are signed, expire, and are invalidated when the password changes', () => {
  const now = 1_800_000_000_000;
  const config = makeConfig();
  const auth = createAuth(config);
  const { token, maxAgeSeconds } = auth.issueSession(now);
  assert.equal(maxAgeSeconds, 60);
  assert.ok(auth.verifySession(token, now + 1000));
  assert.equal(auth.verifySession(token, now + 61_000), null);
  assert.equal(auth.verifySession(`${token}x`, now), null);
  assert.equal(auth.verifySession('not-a-token', now), null);
  assert.equal(auth.verifySession(null, now), null);

  const otherSecret = createAuth(makeConfig({ sessionSecret: 'unaltre-secret-0123456789abcdef0123456789abcdef' }));
  assert.equal(otherSecret.verifySession(token, now), null);

  const changedPassword = createAuth(makeConfig({ password: 'nova-contrasenya' }));
  assert.equal(changedPassword.verifySession(token, now), null);
});

test('session cookie attributes follow secure/auto configuration', () => {
  const auth = createAuth(makeConfig());
  const { token } = auth.issueSession();
  const insecure = auth.sessionCookie({ secure: false }, token, 3600);
  assert.match(insecure, new RegExp(`^${SESSION_COOKIE}=`));
  assert.match(insecure, /HttpOnly/);
  assert.match(insecure, /SameSite=Lax/);
  assert.match(insecure, /Path=\//);
  assert.match(insecure, /Max-Age=3600/);
  assert.doesNotMatch(insecure, /Secure/);

  const secure = auth.sessionCookie({ secure: true }, token, 3600);
  assert.match(secure, /; Secure/);

  const forced = createAuth(makeConfig({ cookieSecure: true }));
  assert.match(forced.sessionCookie({ secure: false }, token, 60), /; Secure/);
  const never = createAuth(makeConfig({ cookieSecure: false }));
  assert.doesNotMatch(never.sessionCookie({ secure: true }, token, 60), /; Secure/);

  assert.match(auth.clearCookie({ secure: false }), /Max-Age=0/);
});

test('parseCookies decodes cookie pairs safely', () => {
  const parsed = parseCookies('a=1; xatvisor_session=abc%2Edef; malformed; b=two=parts');
  assert.equal(parsed.a, '1');
  assert.equal(parsed.xatvisor_session, 'abc.def');
  assert.equal(parsed.b, 'two=parts');
  assert.equal(parsed.malformed, undefined);
  assert.deepEqual(parseCookies(''), {});
  assert.deepEqual(parseCookies(undefined), {});
});

test('login limiter blocks after the configured number of failures and resets on success', () => {
  const limiter = createLoginLimiter({ windowMs: 1000, maxFailures: 3, blockMs: 5000 });
  const t0 = 1_000_000;
  assert.equal(limiter.check('ip1', t0).blocked, false);
  assert.equal(limiter.fail('ip1', t0).blocked, false);
  assert.equal(limiter.fail('ip1', t0 + 100).blocked, false);
  const third = limiter.fail('ip1', t0 + 200);
  assert.equal(third.blocked, true);
  assert.equal(third.retryAfter, 5);

  const blocked = limiter.check('ip1', t0 + 300);
  assert.equal(blocked.blocked, true);
  assert.ok(blocked.retryAfter > 0);

  // Other IPs are unaffected.
  assert.equal(limiter.check('ip2', t0 + 300).blocked, false);

  // Window slides away: after the block expires the IP can try again.
  assert.equal(limiter.check('ip1', t0 + 200 + 5001).blocked, false);

  limiter.fail('ip2', t0);
  limiter.fail('ip2', t0 + 10);
  limiter.success('ip2');
  assert.deepEqual(limiter.fail('ip2', t0 + 20), { blocked: false, retryAfter: 0 });
});
