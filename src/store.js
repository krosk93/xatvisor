import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from './errors.js';

export const CHAT_ID_RE = /^[a-z0-9][a-z0-9-]{0,90}$/;

export function chatsDir(dataDir) {
  return path.join(dataDir, 'chats');
}

export function tmpDir(dataDir) {
  return path.join(dataDir, 'tmp');
}

export function slugifyTitle(title, maxLength = 40) {
  const slug = String(title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return slug || 'xat';
}

export function sanitizeTitle(raw, { fallback = null } = {}) {
  let clean = String(raw ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  clean = Array.from(clean).slice(0, 120).join('').trim();
  if (!clean) {
    if (fallback !== null) return fallback;
    throw new HttpError(400, 'El títol no pot estar buit.', 'INVALID_TITLE');
  }
  return clean;
}

export function validateChatId(id) {
  if (typeof id !== 'string' || !CHAT_ID_RE.test(id)) {
    throw new HttpError(404, 'Xat no trobat.', 'CHAT_NOT_FOUND');
  }
  return id;
}

export function chatDirPath(dataDir, id) {
  validateChatId(id);
  const dir = path.join(chatsDir(dataDir), id);
  return dir;
}

export async function ensureDataDirs(dataDir) {
  await fsp.mkdir(chatsDir(dataDir), { recursive: true });
  await fsp.mkdir(tmpDir(dataDir), { recursive: true });
}

/** Remove leftover partial imports from a previous process. Call on startup. */
export async function cleanupStaleUploads(dataDir) {
  await ensureDataDirs(dataDir);
  const tmp = tmpDir(dataDir);
  for (const entry of await fsp.readdir(tmp, { withFileTypes: true })) {
    await fsp.rm(path.join(tmp, entry.name), { recursive: true, force: true }).catch(() => {});
  }
  const chats = chatsDir(dataDir);
  for (const entry of await fsp.readdir(chats, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('.staging-')) {
      await fsp.rm(path.join(chats, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function atomicWriteJson(filePath, value) {
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value), 'utf8');
  await fsp.rename(tmp, filePath);
}

async function readJson(filePath) {
  const raw = await fsp.readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

/** Allocate a unique, filesystem-safe chat id from the title. */
export async function allocateChatId(dataDir, title) {
  const slug = slugifyTitle(title);
  const root = chatsDir(dataDir);
  await fsp.mkdir(root, { recursive: true });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const suffix = crypto.randomBytes(4).toString('hex');
    const id = `${slug}-${suffix}`.slice(0, 90).replace(/-+$/g, '');
    try {
      await fsp.access(path.join(root, id));
    } catch {
      return id;
    }
  }
  throw new HttpError(500, 'No s\'ha pogut assignar un identificador al xat.', 'ID_ALLOCATION_FAILED');
}

export function summaryFromMeta(meta) {
  const { media: _media, participants: _participants, ...summary } = meta;
  return summary;
}

export async function listChats(dataDir) {
  const root = chatsDir(dataDir);
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const chats = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !CHAT_ID_RE.test(entry.name)) continue;
    try {
      const meta = await readJson(path.join(root, entry.name, 'meta.json'));
      if (meta && meta.id === entry.name) chats.push(summaryFromMeta(meta));
    } catch {
      /* ignore incomplete or foreign directories */
    }
  }
  chats.sort((a, b) => (b.lastTs || 0) - (a.lastTs || 0) || String(b.createdAt).localeCompare(String(a.createdAt)));
  return chats;
}

export async function getChat(dataDir, id) {
  validateChatId(id);
  const dir = chatDirPath(dataDir, id);
  let meta;
  let messages;
  try {
    [meta, messages] = await Promise.all([
      readJson(path.join(dir, 'meta.json')),
      readJson(path.join(dir, 'messages.json')),
    ]);
  } catch {
    throw new HttpError(404, 'Xat no trobat.', 'CHAT_NOT_FOUND');
  }
  if (!meta || meta.id !== id || !Array.isArray(messages)) {
    throw new HttpError(404, 'Xat no trobat.', 'CHAT_NOT_FOUND');
  }
  return { ...meta, messages };
}

export async function renameChat(dataDir, id, rawTitle) {
  validateChatId(id);
  const dir = chatDirPath(dataDir, id);
  let meta;
  try {
    meta = await readJson(path.join(dir, 'meta.json'));
  } catch {
    throw new HttpError(404, 'Xat no trobat.', 'CHAT_NOT_FOUND');
  }
  const title = sanitizeTitle(rawTitle);
  meta.title = title;
  meta.updatedAt = new Date().toISOString();
  await atomicWriteJson(path.join(dir, 'meta.json'), meta);
  return summaryFromMeta(meta);
}

export async function deleteChat(dataDir, id) {
  validateChatId(id);
  const dir = chatDirPath(dataDir, id);
  try {
    await fsp.access(dir);
  } catch {
    throw new HttpError(404, 'Xat no trobat.', 'CHAT_NOT_FOUND');
  }
  await fsp.rm(dir, { recursive: true, force: true });
}

/**
 * Read metadata + validate that the requested stored media file exists in the
 * chat's media index. Never accepts arbitrary paths from the client.
 */
export async function getMeta(dataDir, id) {
  validateChatId(id);
  try {
    return await readJson(path.join(chatDirPath(dataDir, id), 'meta.json'));
  } catch {
    throw new HttpError(404, 'Xat no trobat.', 'CHAT_NOT_FOUND');
  }
}
