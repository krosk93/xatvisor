import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractZip, findChatFile } from '../src/zip.js';
import { HttpError } from '../src/errors.js';
import { DIRECTORY_ATTRS, SYMLINK_ATTRS, makeZip } from './helpers.js';

async function withTempDir(fn) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'xatvisor-zip-'));
  try {
    return await fn(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

test('extractZip decodes UTF-8 names stored without the UTF-8 flag (macOS/Info-ZIP style)', async () => {
  await withTempDir(async (dir) => {
    const zipPath = path.join(dir, 'mac.zip');
    const extraUnicodeName = Buffer.concat([
      Buffer.from([1, 0, 0, 0, 0]), // version 1 + dummy CRC (not checked)
      Buffer.from('Nom amb extra ü.txt', 'utf8'),
    ]);
    const zip = makeZip([
      { name: 'Solucio\u0301.pdf', data: 'pdf', utf8Flag: false },
      { name: 'Solucio\u0301.txt', data: 'txt', utf8Flag: false },
      { name: 'placeholder.txt', data: 'extra', utf8Flag: false, extra: Buffer.concat([Buffer.from([0x75, 0x70, extraUnicodeName.length & 0xff, extraUnicodeName.length >> 8]), extraUnicodeName]) },
      { name: '_chat.txt', data: '[1/2/25 09:00:00] Anna: Hola' },
    ]);
    await fsp.writeFile(zipPath, zip);
    const dest = path.join(dir, 'out');
    const files = await extractZip(zipPath, dest, { maxFiles: 100, maxBytes: 1024 * 1024 });
    const names = files.map((f) => f.relPath).sort();
    assert.deepEqual(names, ['Nom amb extra ü.txt', 'Solucio\u0301.pdf', 'Solucio\u0301.txt', '_chat.txt'].map((n) => n.normalize('NFC')).sort());
    const chat = await findChatFile(dest, files);
    assert.equal(chat.relPath, '_chat.txt');
  });
});

test('extractZip rejects path traversal and absolute paths, skips symlinks and junk', async () => {
  await withTempDir(async (dir) => {
    for (const evilName of ['../evil.txt', 'a/../../evil.txt', '/etc/evil.txt', 'C:\\Windows\\evil.txt']) {
      const zipPath = path.join(dir, 'evil.zip');
      await fsp.writeFile(zipPath, makeZip([{ name: evilName, data: 'x' }]));
      await assert.rejects(
        extractZip(zipPath, path.join(dir, 'out-evil'), { maxFiles: 10, maxBytes: 1024 }),
        (error) => error instanceof HttpError && error.code === 'INVALID_ZIP',
        `expected rejection for ${evilName}`,
      );
    }

    const zipPath = path.join(dir, 'mixed.zip');
    await fsp.writeFile(
      zipPath,
      makeZip([
        { name: 'carpeta/', attrs: DIRECTORY_ATTRS },
        { name: '__MACOSX/._x', data: 'junk' },
        { name: '.DS_Store', data: 'junk' },
        { name: 'carpeta/._fitxer.jpg', data: 'junk' },
        { name: 'carpeta/link', data: '/etc/passwd', attrs: SYMLINK_ATTRS },
        { name: 'carpeta/bo.txt', data: 'contingut' },
        { name: 'carpeta/bo.txt', data: 'duplicat ignorat' },
      ]),
    );
    const dest = path.join(dir, 'out-mixed');
    const files = await extractZip(zipPath, dest, { maxFiles: 10, maxBytes: 1024 });
    assert.deepEqual(files, [{ relPath: 'carpeta/bo.txt', size: 9 }]);
    assert.equal(await fsp.readFile(path.join(dest, 'carpeta', 'bo.txt'), 'utf8'), 'contingut');
    assert.equal(await fsp.access(path.join(dest, 'carpeta', 'link')).then(() => true, () => false), false);
  });
});

test('extractZip enforces file count and uncompressed size limits before writing', async () => {
  await withTempDir(async (dir) => {
    const manyPath = path.join(dir, 'many.zip');
    await fsp.writeFile(manyPath, makeZip(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }))));
    await assert.rejects(
      extractZip(manyPath, path.join(dir, 'many-out'), { maxFiles: 5, maxBytes: 1024 }),
      (error) => error instanceof HttpError && error.status === 413 && error.code === 'TOO_MANY_FILES',
    );

    const bigPath = path.join(dir, 'big.zip');
    await fsp.writeFile(bigPath, makeZip([{ name: 'a.txt', data: '12345' }, { name: 'b.txt', data: '12345' }]));
    await assert.rejects(
      extractZip(bigPath, path.join(dir, 'big-out'), { maxFiles: 10, maxBytes: 8 }),
      (error) => error instanceof HttpError && error.status === 413 && error.code === 'EXTRACT_TOO_LARGE',
    );

    const invalidPath = path.join(dir, 'invalid.zip');
    await fsp.writeFile(invalidPath, Buffer.from('això no és un zip'));
    await assert.rejects(
      extractZip(invalidPath, path.join(dir, 'invalid-out'), { maxFiles: 10, maxBytes: 1024 }),
      (error) => error instanceof HttpError && error.status === 400 && error.code === 'INVALID_ZIP',
    );
  });
});

test('findChatFile prefers _chat.txt, tolerates nested folders and falls back to heuristics', async () => {
  await withTempDir(async (dir) => {
    const zipPath = path.join(dir, 'nested.zip');
    await fsp.writeFile(
      zipPath,
      makeZip([
        { name: 'Notes/readme.txt', data: 'Això només és un fitxer de notes.\nRes a veure amb un xat.' },
        { name: 'Export/_chat.txt', data: '[1/2/25 09:00:00] Anna: Hola\n[1/2/25 09:01:00] Bernat: Ei' },
        { name: 'Export/foto.jpg', data: 'x' },
      ]),
    );
    const dest = path.join(dir, 'nested');
    const files = await extractZip(zipPath, dest, { maxFiles: 10, maxBytes: 1024 * 1024 });
    const chat = await findChatFile(dest, files);
    assert.equal(chat.relPath, 'Export/_chat.txt');

    const zipPath2 = path.join(dir, 'othername.zip');
    await fsp.writeFile(
      zipPath2,
      makeZip([{ name: 'xat-de-whatsapp.txt', data: '[1/2/25 09:00:00] Anna: Hola\n[1/2/25 09:01:00] Bernat: Ei' }]),
    );
    const dest2 = path.join(dir, 'other');
    const files2 = await extractZip(zipPath2, dest2, { maxFiles: 10, maxBytes: 1024 * 1024 });
    const chat2 = await findChatFile(dest2, files2);
    assert.equal(chat2.relPath, 'xat-de-whatsapp.txt');

    const zipPath3 = path.join(dir, 'nochat.zip');
    await fsp.writeFile(zipPath3, makeZip([{ name: 'notes.txt', data: 'Res important.' }]));
    const dest3 = path.join(dir, 'none');
    const files3 = await extractZip(zipPath3, dest3, { maxFiles: 10, maxBytes: 1024 * 1024 });
    assert.equal(await findChatFile(dest3, files3), null);
  });
});
