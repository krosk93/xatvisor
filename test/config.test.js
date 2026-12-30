import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

const baseEnv = {
  CHAT_PASSWORD: 'contrasenya-de-prova',
  SESSION_SECRET: '',
  SESSION_SECRET_FILE: '',
};

test('loadConfig requires CHAT_PASSWORD', () => {
  assert.throws(() => loadConfig({ ...baseEnv, CHAT_PASSWORD: '' }), /CHAT_PASSWORD/);
  assert.throws(() => loadConfig({ ...baseEnv, CHAT_PASSWORD: undefined }), /CHAT_PASSWORD/);
});

test('loadConfig reads SESSION_SECRET_FILE when SESSION_SECRET is empty and gives env precedence', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'xatvisor-config-'));
  try {
    const secretFile = path.join(dir, 'session_secret');
    await fsp.writeFile(secretFile, '  secret-des-del-fitxer-0123456789abcdef  \n', 'utf8');

    const fromFile = loadConfig({ ...baseEnv, SESSION_SECRET_FILE: secretFile });
    assert.equal(fromFile.sessionSecret, 'secret-des-del-fitxer-0123456789abcdef');
    assert.equal(fromFile.generatedSecret, false);

    const fromEnv = loadConfig({
      ...baseEnv,
      SESSION_SECRET: 'secret-de-la-variable',
      SESSION_SECRET_FILE: secretFile,
    });
    assert.equal(fromEnv.sessionSecret, 'secret-de-la-variable');
    assert.equal(fromEnv.generatedSecret, false);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('loadConfig fails clearly for missing or empty SESSION_SECRET_FILE and generates a fallback otherwise', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'xatvisor-config-'));
  try {
    const emptyFile = path.join(dir, 'empty');
    await fsp.writeFile(emptyFile, '   \n', 'utf8');
    assert.throws(
      () => loadConfig({ ...baseEnv, SESSION_SECRET_FILE: path.join(dir, 'no-existeix') }),
      /SESSION_SECRET_FILE/,
    );
    assert.throws(() => loadConfig({ ...baseEnv, SESSION_SECRET_FILE: emptyFile }), /buit/);

    const fallback = loadConfig({ ...baseEnv });
    assert.equal(fallback.generatedSecret, true);
    assert.ok(fallback.sessionSecret.length >= 32);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('loadConfig parses numeric limits and rejects invalid values', () => {
  const cfg = loadConfig({
    ...baseEnv,
    DATA_DIR: './dades-prova',
    MAX_UPLOAD_MB: '512',
    MAX_EXTRACT_MB: '1024',
    MAX_FILES: '250',
    SESSION_TTL_DAYS: '7',
    PORT: '8080',
    TRUST_PROXY: '1',
    COOKIE_SECURE: 'true',
  });
  assert.equal(cfg.maxUploadMb, 512);
  assert.equal(cfg.maxUploadBytes, 512 * 1024 * 1024);
  assert.equal(cfg.maxExtractMb, 1024);
  assert.equal(cfg.maxFiles, 250);
  assert.equal(cfg.sessionTtlDays, 7);
  assert.equal(cfg.port, 8080);
  assert.equal(cfg.trustProxy, true);
  assert.equal(cfg.cookieSecure, true);
  assert.ok(path.isAbsolute(cfg.dataDir));

  assert.throws(() => loadConfig({ ...baseEnv, MAX_UPLOAD_MB: '0' }), /MAX_UPLOAD_MB/);
  assert.throws(() => loadConfig({ ...baseEnv, MAX_FILES: 'abc' }), /MAX_FILES/);
  assert.throws(() => loadConfig({ ...baseEnv, PORT: '70000' }), /PORT/);
});
