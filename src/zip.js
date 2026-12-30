import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { HttpError } from './errors.js';
import { looksLikeChatText } from './parser.js';

function invalidZip(detail = '') {
  return new HttpError(
    400,
    detail
      ? `El fitxer no és un ZIP vàlid: ${detail}`
      : 'El fitxer no és un ZIP vàlid o està malmès.',
    'INVALID_ZIP',
  );
}

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(
      zipPath,
      { lazyEntries: true, autoClose: true, decodeStrings: true, validateEntrySizes: true },
      (err, zip) => {
        if (err) reject(err);
        else resolve(zip);
      },
    );
  });
}

// CP437 code points for bytes 0x80-0xFF, in order. yauzl falls back to CP437
// when a ZIP entry does not set the UTF-8 flag (common with Info-ZIP / macOS
// `zip`). This reverse table lets us recover UTF-8 names that were stored
// without that flag.
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
const CP437_REVERSE = new Map();
for (let i = 0; i < CP437_HIGH.length; i += 1) CP437_REVERSE.set(CP437_HIGH[i], 0x80 + i);

/**
 * Try to repair a CP437-decoded filename that actually contains UTF-8 bytes.
 * Returns null when the name is plain ASCII, valid CP437, or not valid UTF-8.
 */
function recoverUtf8FromCp437(name) {
  if (!/[^\x00-\x7F]/.test(name)) return null;
  const bytes = [];
  for (const ch of name) {
    const code = ch.codePointAt(0);
    if (code < 0x80) {
      bytes.push(code);
      continue;
    }
    const byte = CP437_REVERSE.get(ch);
    if (byte === undefined) return null;
    bytes.push(byte);
  }
  const buf = Buffer.from(bytes);
  const decoded = buf.toString('utf8');
  if (decoded.includes('\uFFFD')) return null;
  if (!/[^\x00-\x7F]/.test(decoded)) return null;
  if (!Buffer.from(decoded, 'utf8').equals(buf)) return null;
  return decoded;
}

/**
 * Decode an entry filename, preferring the Info-ZIP Unicode Path extra field
 * (0x7075) when present and falling back to a CP437 -> UTF-8 repair heuristic.
 */
function decodeEntryName(entry) {
  const rawName = entry.fileName;
  const fields = Array.isArray(entry.extraFields) ? entry.extraFields : [];
  const unicodePath = fields.find((field) => field.id === 0x7075);
  if (unicodePath && unicodePath.data && unicodePath.data.length > 5 && unicodePath.data[0] === 1) {
    const candidate = unicodePath.data.subarray(5).toString('utf8');
    if (candidate && !candidate.includes('\uFFFD')) return candidate.normalize('NFC');
  }
  if (!(entry.generalPurposeBitFlag & 0x800)) {
    const recovered = recoverUtf8FromCp437(rawName);
    if (recovered) return recovered.normalize('NFC');
  }
  return rawName;
}

/**
 * Validate and normalise a zip entry name. Returns null for entries we
 * intentionally skip (macOS metadata, temp files). Throws for unsafe paths.
 */
function normaliseEntryName(fileName) {
  if (typeof fileName !== 'string' || fileName.includes('\0')) {
    throw invalidZip('nom de fitxer no vàlid');
  }
  const unified = fileName.replaceAll('\\', '/');
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) {
    throw invalidZip('el ZIP conté rutes absolutes');
  }
  const rawParts = unified.split('/');
  const parts = [];
  for (const part of rawParts) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw invalidZip('el ZIP conté rutes amb ".."');
    parts.push(part);
  }
  if (parts.length === 0) return null;
  if (parts.includes('__MACOSX')) return null;
  const base = parts[parts.length - 1];
  if (base === '.DS_Store' || base === 'Thumbs.db' || base === 'desktop.ini' || base.startsWith('._')) {
    return null;
  }
  return parts.join('/');
}

/**
 * Stream-extract a ZIP to destDir with limits on entry count and total
 * uncompressed size. Returns a manifest [{ relPath, size }] of written files.
 */
export async function extractZip(zipPath, destDir, { maxFiles = 10000, maxBytes = 4 * 1024 ** 3 } = {}) {
  await fsp.mkdir(destDir, { recursive: true });
  let zip;
  try {
    zip = await openZip(zipPath);
  } catch {
    throw invalidZip();
  }

  return new Promise((resolve, reject) => {
    const files = [];
    const seen = new Set();
    let fileCount = 0;
    let declaredBytes = 0;
    let actualBytes = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      try {
        zip.close();
      } catch {
        /* ignore */
      }
      if (error instanceof HttpError) reject(error);
      else reject(invalidZip('les dades estan malmeses o el format no se suporta'));
    };

    const handleEntry = async (entry) => {
      let decodedName;
      let relPath;
      try {
        decodedName = decodeEntryName(entry);
        relPath = normaliseEntryName(decodedName);
      } catch (error) {
        fail(error);
        return;
      }
      const isDirectory = decodedName.endsWith('/') || decodedName.endsWith('\\');
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      const isSymlink = mode === 0o120000;

      if (!relPath || isDirectory || isSymlink) {
        if (settled) return;
        zip.readEntry();
        return;
      }
      if (seen.has(relPath)) {
        zip.readEntry();
        return;
      }
      if (entry.generalPurposeBitFlag & 0x1) {
        fail(new HttpError(400, 'Els ZIP protegits amb contrasenya no se suporten.', 'ENCRYPTED_ZIP'));
        return;
      }

      fileCount += 1;
      if (fileCount > maxFiles) {
        fail(
          new HttpError(
            413,
            `El ZIP conté massa fitxers (màxim ${maxFiles.toLocaleString('ca-ES')}).`,
            'TOO_MANY_FILES',
          ),
        );
        return;
      }
      const declared = Number(entry.uncompressedSize || 0);
      if (!Number.isFinite(declared) || declared < 0) {
        fail(invalidZip('mida d\'entrada no vàlida'));
        return;
      }
      declaredBytes += declared;
      if (declaredBytes > maxBytes) {
        fail(
          new HttpError(
            413,
            `El contingut descomprimit supera el límit permès (${Math.round(maxBytes / 1024 ** 2).toLocaleString('ca-ES')} MB).`,
            'EXTRACT_TOO_LARGE',
          ),
        );
        return;
      }

      const destPath = path.join(destDir, ...relPath.split('/'));
      const resolvedRoot = path.resolve(destDir) + path.sep;
      if (!path.resolve(destPath).startsWith(resolvedRoot)) {
        fail(invalidZip('ruta de destinació no permesa'));
        return;
      }

      try {
        await fsp.mkdir(path.dirname(destPath), { recursive: true });
        const stream = await new Promise((res, rej) => {
          zip.openReadStream(entry, (err, s) => (err ? rej(err) : res(s)));
        });
        let written = 0;
        stream.on('data', (chunk) => {
          written += chunk.length;
          actualBytes += chunk.length;
          if (actualBytes > maxBytes) {
            stream.destroy(
              new HttpError(
                413,
                `El contingut descomprimit supera el límit permès (${Math.round(maxBytes / 1024 ** 2).toLocaleString('ca-ES')} MB).`,
                'EXTRACT_TOO_LARGE',
              ),
            );
          }
        });
        await pipeline(stream, fs.createWriteStream(destPath));
        if (written !== declared) throw invalidZip('una entrada té una mida incorrecta');
        seen.add(relPath);
        files.push({ relPath, size: declared });
        if (!settled) zip.readEntry();
      } catch (error) {
        fail(error);
      }
    };

    zip.on('error', fail);
    zip.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(files);
    });
    zip.on('entry', (entry) => {
      handleEntry(entry).catch(fail);
    });
    zip.readEntry();
  });
}

async function readHead(filePath, maxBytes = 128 * 1024) {
  const handle = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * Pick the chat text file inside an extracted export. Prefers `_chat.txt`
 * (WhatsApp's canonical name), otherwise tests other .txt files heuristically.
 */
export async function findChatFile(extractDir, files, { maxChatBytes = 64 * 1024 * 1024 } = {}) {
  const txtFiles = files
    .filter((f) => /\.txt$/i.test(f.relPath) && f.size <= maxChatBytes)
    .map((f) => ({
      ...f,
      base: path.posix.basename(f.relPath).toLowerCase(),
      depth: f.relPath.split('/').length,
    }));

  const canonical = txtFiles
    .filter((f) => f.base === '_chat.txt')
    .sort((a, b) => a.depth - b.depth || a.relPath.localeCompare(b.relPath));
  if (canonical.length > 0) return canonical[0];

  const others = txtFiles
    .filter((f) => f.size > 0)
    .sort((a, b) => b.size - a.size);
  for (const f of others) {
    try {
      const sample = await readHead(path.join(extractDir, ...f.relPath.split('/')));
      if (looksLikeChatText(sample)) return f;
    } catch {
      /* ignore unreadable candidates */
    }
  }
  return null;
}
