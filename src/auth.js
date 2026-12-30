import crypto from 'node:crypto';

export const SESSION_COOKIE = 'xatvisor_session';

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(raw);
    } catch {
      result[key] = raw;
    }
  }
  return result;
}

function safeEqualBuffers(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createAuth(config) {
  const passwordHash = sha256(config.password);
  const passwordVersion = crypto
    .createHash('sha256')
    .update(passwordHash)
    .digest('base64url')
    .slice(0, 16);
  const secret = config.sessionSecret;

  function verifyPassword(input) {
    if (typeof input !== 'string' || input.length === 0 || input.length > 1024) return false;
    const candidate = sha256(input);
    return crypto.timingSafeEqual(passwordHash, candidate);
  }

  function issueSession(now = Date.now()) {
    const payload = {
      v: 1,
      iat: now,
      exp: now + config.sessionTtlMs,
      pwv: passwordVersion,
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return { token: `${body}.${sig}`, maxAgeSeconds: Math.floor(config.sessionTtlMs / 1000) };
  }

  function verifySession(token, now = Date.now()) {
    if (typeof token !== 'string' || token.length < 10 || token.length > 2048) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expected = crypto.createHmac('sha256', secret).update(body).digest();
    let given;
    try {
      given = Buffer.from(sig, 'base64url');
    } catch {
      return null;
    }
    if (!safeEqualBuffers(expected, given)) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!payload || typeof payload !== 'object') return null;
    if (payload.v !== 1 || payload.pwv !== passwordVersion) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;
    return payload;
  }

  function isSecureRequest(req) {
    if (config.cookieSecure === true) return true;
    if (config.cookieSecure === false) return false;
    return Boolean(req.secure);
  }

  function sessionCookie(req, token, maxAgeSeconds) {
    const attrs = [
      `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    ];
    if (isSecureRequest(req)) attrs.push('Secure');
    return attrs.join('; ');
  }

  function clearCookie(req) {
    const attrs = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (isSecureRequest(req)) attrs.push('Secure');
    return attrs.join('; ');
  }

  return {
    verifyPassword,
    issueSession,
    verifySession,
    sessionCookie,
    clearCookie,
    passwordVersion,
  };
}

/**
 * Simple in-memory brute-force protection for the login endpoint.
 * After `maxFailures` failed attempts inside `windowMs`, the IP is blocked for
 * `blockMs`. Successful login clears the counter.
 */
export function createLoginLimiter({ windowMs = 10 * 60 * 1000, maxFailures = 5, blockMs = 5 * 60 * 1000, maxEntries = 10000 } = {}) {
  const entries = new Map();

  function prune(now) {
    for (const [key, entry] of entries) {
      const last = Math.max(entry.firstAt, entry.blockedUntil);
      if (now - last > windowMs + blockMs) entries.delete(key);
    }
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  function check(key, now = Date.now()) {
    const entry = entries.get(key);
    if (!entry) return { blocked: false, retryAfter: 0 };
    if (entry.blockedUntil > now) {
      return { blocked: true, retryAfter: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)) };
    }
    if (entry.blockedUntil && entry.blockedUntil <= now) {
      entries.delete(key);
    } else if (now - entry.firstAt > windowMs) {
      entries.delete(key);
    }
    return { blocked: false, retryAfter: 0 };
  }

  function fail(key, now = Date.now()) {
    prune(now);
    let entry = entries.get(key);
    if (!entry || now - entry.firstAt > windowMs) {
      entry = { failures: 0, firstAt: now, blockedUntil: 0 };
    }
    entry.failures += 1;
    if (entry.failures >= maxFailures) {
      entry.blockedUntil = now + blockMs;
      entry.failures = 0;
      entry.firstAt = now;
    }
    entries.set(key, entry);
    return check(key, now);
  }

  function success(key) {
    entries.delete(key);
  }

  return { check, fail, success, _entries: entries };
}
