import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from './errors.js';
import {
  baseNameOf,
  cleanDisplay,
  extensionOf,
  mediaKind,
  mimeFor,
  parseChatText,
  previewForMessage,
} from './parser.js';
import {
  allocateChatId,
  atomicWriteJson,
  chatDirPath,
  ensureDataDirs,
  sanitizeTitle,
  summaryFromMeta,
} from './store.js';
import { extractZip, findChatFile } from './zip.js';

function normKey(value) {
  return String(value ?? '')
    .replaceAll('\\', '/')
    .replace(/^\.?\//, '')
    .normalize('NFC')
    .toLowerCase();
}

function safeExtension(name) {
  const ext = extensionOf(name);
  return /^\.[a-z0-9]{1,10}$/i.test(ext) ? ext : '.bin';
}

/** Multer/busboy may hand us Latin-1 decoded UTF-8 bytes; repair when possible. */
export function normaliseUploadName(rawName) {
  const name = String(rawName || 'xat.zip');
  try {
    const utf8 = Buffer.from(name, 'latin1').toString('utf8');
    if (utf8 && Buffer.from(utf8, 'utf8').toString('latin1') === name && !utf8.includes('\uFFFD')) {
      return utf8.normalize('NFC');
    }
  } catch {
    /* keep original */
  }
  return name.normalize('NFC');
}

export function deriveTitle({ providedTitle, groupName, originalName }) {
  const provided = cleanDisplay(providedTitle || '');
  if (provided) return sanitizeTitle(provided);
  const group = cleanDisplay(groupName || '');
  if (group) return sanitizeTitle(group);
  let base = normaliseUploadName(originalName || 'Xat');
  base = base.replace(/\.zip$/i, '');
  base = base.replace(/^whatsapp chat\s*[-–—]\s*/i, '');
  base = base.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  const title = sanitizeTitle(base, { fallback: 'Xat sense títol' });
  return title;
}

async function moveFile(src, dest) {
  try {
    await fsp.rename(src, dest);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fsp.copyFile(src, dest);
    await fsp.unlink(src);
  }
}

/**
 * Import a WhatsApp export ZIP into the data directory.
 * Returns the public summary (meta without the media index).
 */
export async function importZip({ zipPath, originalName, providedTitle, config }) {
  await ensureDataDirs(config.dataDir);
  const workDir = await fsp.mkdtemp(path.join(config.dataDir, 'tmp', 'import-'));
  const extractDir = path.join(workDir, 'x');
  let stagingDir = null;
  let id = null;

  try {
    const files = await extractZip(zipPath, extractDir, {
      maxFiles: config.maxFiles,
      maxBytes: config.maxExtractBytes,
    });
    if (files.length === 0) {
      throw new HttpError(400, 'El ZIP és buit.', 'EMPTY_ZIP');
    }

    const chatFile = await findChatFile(extractDir, files, { maxChatBytes: config.maxChatTxtBytes });
    if (!chatFile) {
      throw new HttpError(
        400,
        'No s\'ha trobat cap fitxer de xat (_chat.txt) dins del ZIP. Assegura\'t que el ZIP contingui l\'exportació de WhatsApp amb el fitxer _chat.txt.',
        'NO_CHAT_FILE',
      );
    }

    const chatText = await fsp.readFile(path.join(extractDir, ...chatFile.relPath.split('/')), 'utf8');

    const manifestByPath = new Map(files.map((f) => [f.relPath, f]));
    const rootDir = path.posix.dirname(chatFile.relPath);
    const rootPrefix = rootDir === '.' ? '' : `${rootDir}/`;
    const rootFiles = files.filter(
      (f) => f.relPath !== chatFile.relPath && (rootPrefix === '' || f.relPath.startsWith(rootPrefix)),
    );

    const byRel = new Map();
    const byBase = new Map();
    for (const f of rootFiles) {
      const rel = rootPrefix ? f.relPath.slice(rootPrefix.length) : f.relPath;
      if (!rel) continue;
      const entry = { ...f, rel };
      byRel.set(normKey(rel), entry);
      const baseKey = normKey(path.posix.basename(rel));
      if (!byBase.has(baseKey)) byBase.set(baseKey, entry);
    }

    const resolveFile = (ref) => {
      const cleaned = cleanDisplay(ref).replace(/^\.?\//, '');
      const key = normKey(cleaned);
      const baseKey = normKey(baseNameOf(cleaned));
      const found = byRel.get(key) || byBase.get(baseKey);
      return found ? { file: found.relPath, size: found.size } : null;
    };

    const parsed = parseChatText(chatText, { resolveFile });
    if (parsed.messages.length === 0) {
      throw new HttpError(
        400,
        'El fitxer de xat no conté cap missatge reconeixible. Comprova que sigui una exportació de WhatsApp.',
        'EMPTY_CHAT',
      );
    }

    const title = deriveTitle({
      providedTitle,
      groupName: parsed.groupName,
      originalName,
    });
    id = await allocateChatId(config.dataDir, title);
    stagingDir = path.join(config.dataDir, 'chats', `.staging-${id}`);
    await fsp.mkdir(path.join(stagingDir, 'media'), { recursive: true });

    // Assign stored names to every referenced existing file and move it.
    const storedByFile = new Map();
    let counter = 0;
    for (const message of parsed.messages) {
      for (const att of message.media || []) {
        if (att.omitted || att.missing || !att.file) continue;
        if (!storedByFile.has(att.file)) {
          const ext = safeExtension(att.file);
          storedByFile.set(att.file, {
            stored: `m${String(counter + 1).padStart(4, '0')}${ext}`,
            ext,
          });
          counter += 1;
        }
      }
    }

    const mediaMeta = {};
    const mediaByKind = {};
    let mediaSize = 0;
    for (const [file, info] of storedByFile) {
      const manifest = manifestByPath.get(file);
      if (!manifest) {
        // resolveFile only returns manifest paths, so this should not happen.
        throw new HttpError(500, 'Error intern en indexar els fitxers del xat.', 'IMPORT_INDEX_ERROR');
      }
      const src = path.join(extractDir, ...file.split('/'));
      const dest = path.join(stagingDir, 'media', info.stored);
      await moveFile(src, dest);
      const kind = mediaKind(file);
      const name = cleanDisplay(path.posix.basename(file));
      mediaMeta[info.stored] = {
        name,
        size: manifest.size,
        mime: mimeFor(file),
        kind,
      };
      mediaByKind[kind] = (mediaByKind[kind] || 0) + 1;
      mediaSize += manifest.size;
    }

    // Replace parser-internal attachment fields with their public shape.
    for (const message of parsed.messages) {
      if (!message.media || message.media.length === 0) continue;
      message.media = message.media.map((att) => {
        if (att.omitted) return { omitted: true, kind: att.kind, label: att.label };
        if (att.missing) return { missing: true, kind: att.kind, name: att.name };
        const info = storedByFile.get(att.file);
        return { stored: info.stored };
      });
    }

    const now = new Date().toISOString();
    const lastMessage = parsed.messages[parsed.messages.length - 1];
    const stats = {
      ...parsed.stats,
      mediaFiles: storedByFile.size,
      mediaSize,
      mediaByKind,
    };
    const meta = {
      version: 1,
      id,
      title,
      createdAt: now,
      updatedAt: now,
      sourceName: normaliseUploadName(originalName || 'xat.zip'),
      chatFile: path.posix.basename(chatFile.relPath),
      firstTs: stats.firstTs,
      lastTs: stats.lastTs,
      lastPreview: previewForMessage(lastMessage, mediaMeta),
      stats,
      participants: parsed.participants,
      media: mediaMeta,
    };

    await atomicWriteJson(path.join(stagingDir, 'meta.json'), meta);
    await atomicWriteJson(path.join(stagingDir, 'messages.json'), parsed.messages);
    // Keep the original text as a fallback/debug artefact (small compared to media).
    await fsp.writeFile(path.join(stagingDir, 'chat.txt'), chatText, 'utf8');

    const finalDir = chatDirPath(config.dataDir, id);
    await fsp.rename(stagingDir, finalDir);
    stagingDir = null;
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});

    return summaryFromMeta(meta);
  } catch (error) {
    if (stagingDir) await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    if (error instanceof HttpError) throw error;
    if (error && error.code === 'ENOSPC') {
      throw new HttpError(507, 'No hi ha prou espai al disc per guardar el xat.', 'NO_SPACE');
    }
    throw error;
  }
}

export function randomUploadName() {
  return `upload-${crypto.randomBytes(12).toString('hex')}.zip`;
}
