import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { cleanupStaleUploads } from '../src/store.js';
import { makeSampleZip, makeZip } from './helpers.js';

const silentLogger = { error() {}, warn() {}, log() {} };

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function baseUrl(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

async function login(base, password, extra = {}) {
  const res = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
    ...extra,
  });
  const list = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')].filter(Boolean);
  const setCookie = list[0] || '';
  return { res, setCookie, cookie: setCookie.split(';')[0] };
}

async function uploadChat(base, cookie, buf, filename, title = '', { csrf = true } = {}) {
  const fd = new FormData();
  if (title !== null) fd.append('title', title);
  fd.append('file', new Blob([buf], { type: 'application/zip' }), filename);
  const headers = { Cookie: cookie };
  if (csrf) headers['X-Requested-With'] = 'xatvisor';
  return fetch(`${base}/api/chats`, { method: 'POST', headers, body: fd });
}

function makeSecondChatText() {
  return [
    '[5/3/26 18:00:00] ~\u202fMaria: Hola!',
    '[5/3/26 18:01:00] ~\u202fPere: Mira el fitxer \u200e<adjunt: notes.html>',
    '[5/3/26 18:02:00] ~\u202fMaria: \u200e<adjunt: foto sin espacios.jpg>',
    '[5/3/26 18:03:00] ~\u202fMaria: Fins aviat.',
    '',
  ].join('\n');
}

function makeSecondChatZip() {
  return makeZip([
    { name: '_chat.txt', data: makeSecondChatText() },
    { name: 'notes.html', data: '<h1>hola</h1><script>alert(1)</script>' },
    { name: 'foto sin espacios.jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]) },
  ]);
}

test('API: auth, upload, multiple chats, media, persistence and management', async (t) => {
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'xatvisor-api-'));
  const dataDir = path.join(workDir, 'data');
  const env = {
    CHAT_PASSWORD: 'test-password-123',
    SESSION_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    DATA_DIR: dataDir,
    MAX_UPLOAD_MB: '6',
    MAX_EXTRACT_MB: '3',
    MAX_FILES: '40',
  };
  const config = loadConfig(env);
  await cleanupStaleUploads(config.dataDir);
  let server = await listen(createApp(config, { logger: silentLogger }));
  let base = baseUrl(server);
  let cookie = '';
  let firstChatId = '';
  let secondChatId = '';
  let firstChat = null;
  const photoStored = [];

  t.after(async () => {
    await close(server).catch(() => {});
    await fsp.rm(workDir, { recursive: true, force: true });
  });

  await t.test('public routes and authentication gate', async () => {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    const loginPage = await fetch(`${base}/login`);
    assert.equal(loginPage.status, 200);
    const html = await loginPage.text();
    assert.match(html, /id="password"/);
    assert.match(html, /type="password"/);
    assert.doesNotMatch(html, /name="username"|type="email"/);
    assert.match(loginPage.headers.get('content-security-policy') || '', /default-src 'self'/);
    assert.equal(loginPage.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(loginPage.headers.get('x-frame-options'), 'DENY');

    const root = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/login');

    const chats = await fetch(`${base}/api/chats`);
    assert.equal(chats.status, 401);
    assert.equal((await chats.json()).code, 'UNAUTHENTICATED');

    const appJs = await fetch(`${base}/app.js`, { redirect: 'manual' });
    assert.equal(appJs.status, 302);
    assert.equal(appJs.headers.get('location'), '/login');

    const media = await fetch(`${base}/api/chats/inexistent/media/m0001.jpg`);
    assert.equal(media.status, 401);

    const logout = await fetch(`${base}/api/logout`, { method: 'POST' });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);
  });

  await t.test('login: wrong password rejected, valid password sets a hardened cookie', async () => {
    const wrong = await login(base, 'contrasenya-incorrecta');
    assert.equal(wrong.res.status, 401);
    assert.equal((await wrong.res.json()).code, 'INVALID_PASSWORD');
    assert.equal(wrong.setCookie, '');

    const empty = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(empty.status, 401);

    const ok = await login(base, 'test-password-123');
    assert.equal(ok.res.status, 200);
    assert.equal((await ok.res.json()).ok, true);
    assert.match(ok.setCookie, /xatvisor_session=/);
    assert.match(ok.setCookie, /HttpOnly/);
    assert.match(ok.setCookie, /SameSite=Lax/);
    assert.match(ok.setCookie, /Path=\//);
    assert.match(ok.setCookie, /Max-Age=\d+/);
    assert.doesNotMatch(ok.setCookie, /Secure/); // plain HTTP request with COOKIE_SECURE=auto
    cookie = ok.cookie;
    assert.match(cookie, /^xatvisor_session=/);

    const tampered = await fetch(`${base}/api/chats`, { headers: { Cookie: `${cookie}tampered` } });
    assert.equal(tampered.status, 401);

    const loginWhenAuthed = await fetch(`${base}/login`, { headers: { Cookie: cookie }, redirect: 'manual' });
    assert.equal(loginWhenAuthed.status, 302);
    assert.equal(loginWhenAuthed.headers.get('location'), '/');

    const home = await fetch(`${base}/`, { headers: { Cookie: cookie } });
    assert.equal(home.status, 200);
    assert.match(await home.text(), /XatVisor/);

    const appJs = await fetch(`${base}/app.js`, { headers: { Cookie: cookie } });
    assert.equal(appJs.status, 200);
    assert.match(await appJs.text(), /'use strict'/);

    const info = await fetch(`${base}/api/config`, { headers: { Cookie: cookie } });
    assert.equal(info.status, 200);
    const cfg = await info.json();
    assert.equal(cfg.maxUploadMb, 6);
    assert.equal(cfg.maxFiles, 40);
  });

  await t.test('upload requires auth and CSRF header', async () => {
    const zip = makeSampleZip();
    const noCookie = await uploadChat(base, '', zip, 'chat.zip');
    assert.equal(noCookie.status, 401);

    const noCsrf = await uploadChat(base, cookie, zip, 'chat.zip', 'Prova', { csrf: false });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).code, 'CSRF_CHECK_FAILED');

    const list = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json();
    assert.equal(list.chats.length, 0);
  });

  await t.test('upload a nested export ZIP and populate metadata, files and indexes', async () => {
    const zip = makeSampleZip();
    assert.ok(zip.length > 100);
    const res = await uploadChat(base, cookie, zip, 'WhatsApp Chat - Exemple.zip', '');
    assert.equal(res.status, 201);
    const body = await res.json();
    const chat = body.chat;
    firstChatId = chat.id;

    assert.match(firstChatId, /^grup-exemple-[a-f0-9]{8}$/);
    assert.equal(chat.title, 'Grup Exemple');
    assert.equal(chat.media, undefined);
    assert.equal(chat.participants, undefined);
    assert.equal(chat.stats.participants, 3);
    assert.equal(chat.stats.byKind.system, 4);
    assert.equal(chat.stats.byKind.deleted, 1);
    assert.equal(chat.stats.mediaFiles, 5);
    assert.equal(chat.stats.missingAttachments, 1);
    assert.equal(chat.stats.omittedMedia, 2);
    assert.equal(chat.stats.mediaByKind.image, 1);
    assert.equal(chat.stats.mediaByKind.sticker, 1);
    assert.equal(chat.stats.mediaByKind.audio, 1);
    assert.equal(chat.stats.mediaByKind.gif, 1);
    assert.equal(chat.stats.mediaByKind.document, 1);
    assert.ok(chat.stats.mediaSize > 0);
    assert.equal(chat.lastPreview, 'mira https://example.com/ruta_(x) fi.');
    assert.equal(chat.sourceName, 'WhatsApp Chat - Exemple.zip');

    const onDisk = await fsp.readdir(path.join(dataDir, 'chats', firstChatId, 'media'));
    assert.equal(onDisk.length, 5);
    assert.ok(onDisk.every((n) => /^m\d{4}\.[a-z0-9]+$/.test(n)));
    // Unreferenced HTML, .DS_Store and __MACOSX junk must not be kept.
    assert.ok(!onDisk.some((n) => n.endsWith('.html') || n.includes('DS_Store')));
    const chatTxt = await fsp.readFile(path.join(dataDir, 'chats', firstChatId, 'chat.txt'), 'utf8');
    assert.match(chatTxt, /Grup Exemple/);

    const list = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json();
    assert.equal(list.chats.length, 1);
    assert.equal(list.chats[0].id, firstChatId);
    assert.equal(list.chats[0].media, undefined);
    assert.equal(list.chats[0].participants, undefined);
  });

  await t.test('GET chat returns normalised messages and media index', async () => {
    const res = await fetch(`${base}/api/chats/${firstChatId}`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /private/);
    const chat = await res.json();
    firstChat = chat;
    assert.equal(chat.id, firstChatId);
    assert.equal(chat.title, 'Grup Exemple');
    assert.equal(chat.messages.length, chat.stats.messages);
    assert.equal(chat.participants.length, 3);
    assert.equal(Object.keys(chat.media).length, 5);

    const photoMsg = chat.messages.find((m) => m.text === 'Mira això');
    assert.equal(photoMsg.kind, 'media');
    assert.equal(photoMsg.media.length, 1);
    const stored = photoMsg.media[0].stored;
    photoStored.push(stored);
    assert.equal(chat.media[stored].kind, 'image');
    assert.equal(chat.media[stored].mime, 'image/jpeg');
    assert.equal(chat.media[stored].size, 8);
    assert.equal(chat.media[stored].name, '00000001-PHOTO-2025-02-01-09-04-00.jpg');

    const gifMsg = chat.messages.find((m) => (m.media || []).some((a) => a.stored && chat.media[a.stored].kind === 'gif'));
    assert.ok(gifMsg);
    assert.equal(chat.media[gifMsg.media[0].stored].mime, 'video/mp4');

    const pdfMsg = chat.messages.find((m) => (m.media || []).some((a) => a.stored && chat.media[a.stored].name === 'Informe.pdf'));
    assert.ok(pdfMsg);
    assert.equal(pdfMsg.text, '');
    assert.equal(chat.media[pdfMsg.media[0].stored].mime, 'application/pdf');

    // Missing and omitted media are preserved as placeholders.
    const missing = chat.messages.find((m) => m.text === 'fitxer perdut');
    assert.deepEqual(missing.media, [{ missing: true, kind: 'document', name: 'no-existeix.pdf' }]);
    const omitted = chat.messages.find((m) => (m.media || []).some((a) => a.omitted));
    assert.equal(omitted.media[0].omitted, true);

    // Raw HTML from a message is data, never markup injected into the API shape.
    const htmlMsg = chat.messages.find((m) => m.text.includes('<span style='));
    assert.ok(htmlMsg);
  });

  await t.test('media endpoint enforces auth, serves inline/download, byte ranges, and blocks traversal', async () => {
    const stored = photoStored[0];
    const url = `${base}/api/chats/${firstChatId}/media/${stored}`;

    assert.equal((await fetch(url)).status, 401);

    const inline = await fetch(url, { headers: { Cookie: cookie } });
    assert.equal(inline.status, 200);
    assert.equal(inline.headers.get('content-type'), 'image/jpeg');
    assert.match(inline.headers.get('content-disposition') || '', /^inline;/);
    assert.equal(inline.headers.get('x-content-type-options'), 'nosniff');
    assert.match(inline.headers.get('cache-control') || '', /private/);
    assert.deepEqual(Buffer.from(await inline.arrayBuffer()), Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3, 4]));

    const download = await fetch(`${url}?download=1`, { headers: { Cookie: cookie } });
    assert.equal(download.status, 200);
    const disposition = download.headers.get('content-disposition') || '';
    assert.match(disposition, /^attachment;/);
    assert.match(disposition, /filename\*=UTF-8''/);

    const pdfStored = Object.keys(firstChat.media).find((k) => firstChat.media[k].name === 'Informe.pdf');
    const pdf = await fetch(`${base}/api/chats/${firstChatId}/media/${pdfStored}`, { headers: { Cookie: cookie } });
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.headers.get('content-disposition') || '', /^inline;/);

    const audioStored = Object.keys(firstChat.media).find((k) => firstChat.media[k].kind === 'audio');
    const ranged = await fetch(`${base}/api/chats/${firstChatId}/media/${audioStored}`, {
      headers: { Cookie: cookie, Range: 'bytes=0-3' },
    });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-range'), 'bytes 0-3/12');
    assert.equal(ranged.headers.get('accept-ranges'), 'bytes');
    assert.equal(await ranged.text(), 'OggS');

    const unknown = await fetch(`${base}/api/chats/${firstChatId}/media/m9999.jpg`, { headers: { Cookie: cookie } });
    assert.equal(unknown.status, 404);
    const traversal = await fetch(`${base}/api/chats/${firstChatId}/media/..%2F..%2Fmeta.json`, { headers: { Cookie: cookie } });
    assert.equal(traversal.status, 404);
    const missingChat = await fetch(`${base}/api/chats/inexistent/media/${stored}`, { headers: { Cookie: cookie } });
    assert.equal(missingChat.status, 404);
  });

  await t.test('invalid ZIPs are rejected with clear errors and leave no chats behind', async () => {
    const badZip = await uploadChat(base, cookie, Buffer.from('no és un zip'), 'fals.zip');
    assert.equal(badZip.status, 400);
    assert.equal((await badZip.json()).code, 'INVALID_ZIP');

    const notZipName = await uploadChat(base, cookie, makeSampleZip(), 'xat.txt');
    assert.equal(notZipName.status, 400);
    assert.equal((await notZipName.json()).code, 'NOT_A_ZIP');

    const noChatZip = makeZip([{ name: 'notes/readme.txt', data: 'Això només és un fitxer de notes.\nRes a veure amb un xat.' }]);
    const noChat = await uploadChat(base, cookie, noChatZip, 'sense-xat.zip');
    assert.equal(noChat.status, 400);
    assert.equal((await noChat.json()).code, 'NO_CHAT_FILE');

    const emptyZip = await uploadChat(base, cookie, makeZip([]), 'buit.zip');
    assert.equal(emptyZip.status, 400);
    assert.equal((await emptyZip.json()).code, 'EMPTY_ZIP');

    const traversalZip = makeZip([
      { name: '../evil.txt', data: 'x' },
      { name: '_chat.txt', data: '[1/2/25 09:00:00] Anna: Hola' },
    ]);
    const traversal = await uploadChat(base, cookie, traversalZip, 'traversal.zip');
    assert.equal(traversal.status, 400);
    assert.equal((await traversal.json()).code, 'INVALID_ZIP');

    const tooMany = makeZip(
      Array.from({ length: 42 }, (_, i) => ({ name: `fitxer-${i}.txt`, data: 'x' })),
    );
    const tooManyRes = await uploadChat(base, cookie, tooMany, 'massa-fitxers.zip');
    assert.equal(tooManyRes.status, 413);
    assert.equal((await tooManyRes.json()).code, 'TOO_MANY_FILES');

    const tooLargeExtract = makeZip([
      { name: '_chat.txt', data: '[1/2/25 09:00:00] Anna: Hola' },
      { name: 'gran.bin', data: Buffer.alloc(3 * 1024 * 1024 + 1000, 1) },
    ]);
    const tooLargeRes = await uploadChat(base, cookie, tooLargeExtract, 'gran.zip');
    assert.equal(tooLargeRes.status, 413);
    assert.equal((await tooLargeRes.json()).code, 'EXTRACT_TOO_LARGE');

    const tooLargeUpload = Buffer.alloc(6 * 1024 * 1024 + 1000, 2);
    const uploadRes = await uploadChat(base, cookie, tooLargeUpload, 'enorme.zip');
    assert.equal(uploadRes.status, 413);
    assert.equal((await uploadRes.json()).code, 'FILE_TOO_LARGE');

    const list = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json();
    assert.equal(list.chats.length, 1);
    const tmpEntries = await fsp.readdir(path.join(dataDir, 'tmp'));
    assert.deepEqual(tmpEntries, []);
  });

  await t.test('second ZIP upload (flat root, Unicode filename) supports multiple chats', async () => {
    const res = await uploadChat(base, cookie, makeSecondChatZip(), 'WhatsApp Chat - ☕ Equip_2.zip', '');
    assert.equal(res.status, 201);
    const body = await res.json();
    secondChatId = body.chat.id;
    assert.equal(body.chat.title, '☕ Equip 2');
    assert.equal(body.chat.stats.mediaFiles, 2);
    assert.equal(body.chat.stats.byKind.system, 0);
    assert.equal(body.chat.stats.participants, 2);
    assert.equal(body.chat.lastPreview, 'Fins aviat.');

    const list = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json();
    assert.equal(list.chats.length, 2);
    // Most recent conversation first.
    assert.equal(list.chats[0].id, secondChatId);
    assert.equal(list.chats[1].id, firstChatId);

    const chat = await (await fetch(`${base}/api/chats/${secondChatId}`, { headers: { Cookie: cookie } })).json();
    const htmlAtt = chat.messages.flatMap((m) => m.media || []).find((a) => a.stored && chat.media[a.stored].name === 'notes.html');
    assert.ok(htmlAtt);
    const htmlRes = await fetch(`${base}/api/chats/${secondChatId}/media/${htmlAtt.stored}`, { headers: { Cookie: cookie } });
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /^text\/html/);
    assert.match(htmlRes.headers.get('content-disposition') || '', /^attachment;/);

    const imgAtt = chat.messages.flatMap((m) => m.media || []).find((a) => a.stored && chat.media[a.stored].name === 'foto sin espacios.jpg');
    assert.ok(imgAtt);
    const imgDl = await fetch(`${base}/api/chats/${secondChatId}/media/${imgAtt.stored}?download=1`, { headers: { Cookie: cookie } });
    const disp = imgDl.headers.get('content-disposition') || '';
    assert.match(disp, /^attachment;/);
    assert.ok(disp.includes("filename*=UTF-8''foto%20sin%20espacios.jpg"));
    assert.ok(disp.includes('filename="foto sin espacios.jpg"'));
  });

  await t.test('rename chat via PATCH with validation and CSRF checks', async () => {
    const noCsrf = await fetch(`${base}/api/chats/${secondChatId}`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Altre nom' }),
    });
    assert.equal(noCsrf.status, 403);

    const ok = await fetch(`${base}/api/chats/${secondChatId}`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'xatvisor' },
      body: JSON.stringify({ title: '  Equip   renovat  ' }),
    });
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.equal(data.chat.title, 'Equip renovat');

    const empty = await fetch(`${base}/api/chats/${secondChatId}`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'xatvisor' },
      body: JSON.stringify({ title: '   ' }),
    });
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).code, 'INVALID_TITLE');

    const missing = await fetch(`${base}/api/chats/no-existeix`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'xatvisor' },
      body: JSON.stringify({ title: 'X' }),
    });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'CHAT_NOT_FOUND');

    const list = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json();
    assert.equal(list.chats.find((c) => c.id === secondChatId).title, 'Equip renovat');
  });

  await t.test('chats persist across an app restart with the same data directory and secret', async () => {
    await close(server);
    await cleanupStaleUploads(dataDir);
    const newConfig = loadConfig(env);
    server = await listen(createApp(newConfig, { logger: silentLogger }));
    base = baseUrl(server);

    const listRes = await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } });
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(list.chats.length, 2);
    assert.equal(list.chats.find((c) => c.id === secondChatId).title, 'Equip renovat');

    const chatRes = await fetch(`${base}/api/chats/${firstChatId}`, { headers: { Cookie: cookie } });
    assert.equal(chatRes.status, 200);
    assert.equal((await chatRes.json()).messages.length, firstChat.messages.length);

    const mediaRes = await fetch(`${base}/api/chats/${firstChatId}/media/${photoStored[0]}`, { headers: { Cookie: cookie } });
    assert.equal(mediaRes.status, 200);
  });

  await t.test('delete chat removes metadata, messages and media; validation and CSRF apply', async () => {
    const noCsrf = await fetch(`${base}/api/chats/${firstChatId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(noCsrf.status, 403);

    const res = await fetch(`${base}/api/chats/${firstChatId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, 'X-Requested-With': 'xatvisor' },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);

    const dirExists = await fsp.access(path.join(dataDir, 'chats', firstChatId)).then(() => true, () => false);
    assert.equal(dirExists, false);

    assert.equal((await fetch(`${base}/api/chats/${firstChatId}`, { headers: { Cookie: cookie } })).status, 404);
    assert.equal((await fetch(`${base}/api/chats/${firstChatId}/media/${photoStored[0]}`, { headers: { Cookie: cookie } })).status, 404);

    const deleteMissing = await fetch(`${base}/api/chats/${firstChatId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, 'X-Requested-With': 'xatvisor' },
    });
    assert.equal(deleteMissing.status, 404);

    const list = await (await fetch(`${base}/api/chats`, { headers: { Cookie: cookie } })).json();
    assert.equal(list.chats.length, 1);
    assert.equal(list.chats[0].id, secondChatId);

    const unknownApi = await fetch(`${base}/api/recurs-inexistent`, { headers: { Cookie: cookie } });
    assert.equal(unknownApi.status, 404);
  });
});
