/**
 * Parser for WhatsApp chat exports.
 *
 * Primary format (the one produced by Catalan WhatsApp exports):
 *   [1/2/25 09:30:00] ~ Anna: Hola!
 *   [1/2/25 09:31:10] ~ Bernat: text d'exemple ‎<adjunt: 00000001-PHOTO-2025-01-01-10-30-00.jpg>
 *
 * Also tolerates the common comma / hyphen / AM-PM variants. Timestamps in the
 * export are wall-clock times without a timezone, so we store them as a
 * "pseudo UTC" epoch (Date.UTC of the local components) and always format them
 * back with UTC getters on the client. That keeps message ordering and date
 * grouping independent from the server/browser timezone.
 */

const BIDI_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

// [d/m/y h:mm(:ss) (am|pm)] Sender: text
const BRACKET_RE =
  /^[\u200e\u200f\ufeff]*\[(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?[ \t]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[ \t]*([ap])\.?[ \t]*m\.?)?\][ \t]+(.+?):(?:[ \t]([\s\S]*)|$)/i;
// d/m/y, h:mm(:ss) (am|pm) - Sender: text
const HYPHEN_RE =
  /^[\u200e\u200f\ufeff]*(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?[ \t]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[ \t]*([ap])\.?[ \t]*m\.?)?[ \t]+-[ \t]+(.+?):(?:[ \t]([\s\S]*)|$)/i;

const DATE_ORDER_RE =
  /^[\u200e\u200f\ufeff]*(?:\[)?(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?[ \t]+\d{1,2}:\d{2}/;

const EDIT_RE =
  /(?:\u200e|\u200f)?\s*<(?:Aquest missatge s'ha editat|Missatge editat|This message was edited)>/gi;
const ATTACHMENT_RE =
  /(?:\u200e|\u200f)?\s*<(?:adjunt|attached|attachment|fitxer adjunt):\s*([^<>]+?)>/gi;
const OMITTED_RE =
  /(?:\u200e|\u200f)?[ \t]*((?:Imatge|Vídeo|Video|GIF|Adhesiu|Sticker|Àudio|Audio|Multimèdia|Document|Contacte|imatge|vídeo|adhesiu|sticker|àudio|multimèdia|document|contacte)\s+om(?:ès|esa|esos|eses)\.?)/gi;
const DOC_METADATA_RE =
  /^\s*(.*?)\s*•\s*[\u200e\u200f]?\s*\d+\s+(?:pàgina|pàgines|página|páginas|page|pages)\s*[\u200e\u200f]?\s*$/i;
const DELETED_RE =
  /^(?:Aquest missatge s'ha suprimit|Aquest missatge s'ha eliminat|S'ha suprimit aquest missatge|Missatge suprimit|Missatge eliminat|This message was deleted)\.?$/i;

const SYSTEM_RE =
  /(?:ha creat aquest grup|ha desactivat el grup|ha activat el grup|ha canviat\b|s'hi ha unit|s'ha unit|ha afegit|ha eliminat|ha sortit|ha ancorat|ha desancorat|missatges i les trucades estan xifrats|benvinguda al grup|esperant aquest missatge|només pot llegir els missatges|s'ha afegit|s'ha eliminat|t'ha afegit|created group|changed the subject|changed this group|joined using this group|messages and calls are end-to-end encrypted|waiting for this message|you were added)/i;

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.heic', '.heif']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.3gp', '.m4v', '.avi']);
const AUDIO_EXT = new Set(['.opus', '.ogg', '.oga', '.mp3', '.m4a', '.aac', '.wav', '.amr', '.flac']);
const STICKER_EXT = new Set(['.webp', '.was']);
const PDF_EXT = new Set(['.pdf']);

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.3gp': 'video/3gpp',
  '.avi': 'video/x-msvideo',
  '.opus': 'audio/ogg; codecs=opus',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.amr': 'audio/amr',
  '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.7z': 'application/x-7z-compressed',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.epub': 'application/epub+zip',
  '.azw3': 'application/vnd.amazon.ebook',
  '.vcf': 'text/vcard; charset=utf-8',
  '.ics': 'text/calendar; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
};

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Remove bidirectional control characters, contact prefixes, etc. Keep emoji. */
export function cleanDisplay(raw) {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(/~\u202f/g, '')
    .replace(BIDI_RE, '')
    .replace(/\u202f/g, ' ')
    .trim();
}

export function cleanSender(raw) {
  return cleanDisplay(raw).replace(/\u00a0/g, ' ').replace(/[ \t]{2,}/g, ' ').trim() || 'Desconegut';
}

export function extensionOf(name) {
  const base = String(name ?? '').replace(/\\/g, '/').split('/').pop() || '';
  const idx = base.lastIndexOf('.');
  if (idx <= 0) return '';
  return base.slice(idx).toLowerCase();
}

export function baseNameOf(ref) {
  return String(ref ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || String(ref ?? '');
}

export function mimeFor(name) {
  return MIME_BY_EXT[extensionOf(name)] || 'application/octet-stream';
}

/** Classify an attachment based on the export filename and extension. */
export function mediaKind(name) {
  const base = baseNameOf(name).toUpperCase();
  const ext = extensionOf(name);
  const hasToken = (token) => new RegExp(`(?:^|[-_ ])${token}[-_ ]`).test(base);
  if (hasToken('AUDIO') || AUDIO_EXT.has(ext)) return 'audio';
  if (hasToken('GIF')) return 'gif';
  if (hasToken('VIDEO') || VIDEO_EXT.has(ext)) return 'video';
  if (hasToken('STICKER')) return 'sticker';
  if (STICKER_EXT.has(ext)) return 'sticker';
  if (hasToken('PHOTO') || IMAGE_EXT.has(ext)) return 'image';
  if (PDF_EXT.has(ext)) return 'document';
  return 'document';
}

function parseDateParts(raw) {
  const [, dRaw, mRaw, yRaw, hRaw, minRaw, sRaw, ampm] = raw;
  const year = yRaw.length <= 2 ? 2000 + Number(yRaw) : Number(yRaw);
  return {
    day: Number(dRaw),
    month: Number(mRaw),
    year,
    hour: Number(hRaw),
    minute: Number(minRaw),
    second: Number(sRaw ?? 0),
    ampm: ampm ? ampm.toLowerCase() : null,
  };
}

function buildTimestamp(parts, dayFirst) {
  let { day, month, year, hour, minute, second, ampm } = parts;
  if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return null;
  if (!dayFirst) [day, month] = [month, day];
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (ampm === 'p' ? 12 : 0);
  }
  if (year < 1970 || year > 2200) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const dt = new Date(ms);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return {
    ts: ms,
    isoDate: `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
    clock: `${pad(hour)}:${pad(minute)}`,
    dateTime: `${pad(year, 4)}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`,
  };
}

function matchMessageLine(line) {
  return BRACKET_RE.exec(line) || HYPHEN_RE.exec(line);
}

function detectDayFirst(lines) {
  let sawDayFirst = false;
  let sawMonthFirst = false;
  for (const line of lines) {
    const m = DATE_ORDER_RE.exec(line);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) sawDayFirst = true;
    else if (b > 12 && a <= 12) sawMonthFirst = true;
    if (sawDayFirst || sawMonthFirst) break;
  }
  if (sawMonthFirst && !sawDayFirst) return false;
  return true;
}

/** Quick heuristic used to choose the chat text file inside a ZIP. */
export function looksLikeChatText(sample) {
  const lines = String(sample ?? '').replace(/^\ufeff/, '').split(/\r\n|\n|\r/).slice(0, 200);
  let matches = 0;
  let checked = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    checked += 1;
    if (matchMessageLine(line)) {
      matches += 1;
      if (matches >= 2) return true;
    }
  }
  return matches >= 1 && checked <= 2;
}

export function isMessageStartLine(line) {
  return Boolean(matchMessageLine(line));
}

/**
 * Parse raw chat text.
 *
 * @param {string} text
 * @param {{ resolveFile?: (ref: string) => ({ file: string, size: number } | null) }} [options]
 */
export function parseChatText(text, options = {}) {
  const resolveFile = options.resolveFile || (() => null);
  const source = String(text ?? '').replace(/^\ufeff/, '');
  const lines = source.split(/\r\n|\n|\r/);
  const dayFirst = detectDayFirst(lines);

  /** @type {Array<{ts:number,isoDate:string,clock:string,dateTime:string,senderRaw:string,rawText:string,startedWithLrm:boolean}>} */
  const rawMessages = [];
  let current = null;

  for (const line of lines) {
    const m = matchMessageLine(line);
    if (m) {
      const built = buildTimestamp(parseDateParts(m), dayFirst);
      if (built) {
        current = {
          ...built,
          senderRaw: m[8],
          rawText: m[9] ?? '',
          startedWithLrm: /^[\u200e\u200f\ufeff]/.test(m[9] ?? '') || /^[\u200e\u200f\ufeff]/.test(line),
        };
        rawMessages.push(current);
        continue;
      }
    }
    if (current) {
      current.rawText += `\n${line}`;
    }
  }

  // Strip trailing blank lines added by the final newline of the file, etc.
  for (const m of rawMessages) m.rawText = m.rawText.replace(/\s+$/u, '');

  // Discover group name / system sender from the first system notices.
  let groupSender = null;
  let groupName = null;
  for (const entry of rawMessages) {
    const plain = cleanDisplay(entry.rawText);
    if (/missatges i les trucades estan xifrats|messages and calls are end-to-end encrypted/i.test(plain)) {
      groupSender = cleanSender(entry.senderRaw);
    }
    const welcome = plain.match(/benvinguda al grup:\s*(.+)$/i) || plain.match(/welcome to the group[: ]+(.+)$/i);
    if (welcome) {
      groupName = welcome[1].trim();
      if (!groupSender) groupSender = cleanSender(entry.senderRaw);
    }
  }

  const messages = [];
  const counts = new Map();
  const senderNames = [];
  /** @type {Map<string, number>} */
  const senderIndex = new Map();

  for (const entry of rawMessages) {
    let body = entry.rawText;
    let edited = false;
    if (EDIT_RE.test(body)) {
      edited = true;
      EDIT_RE.lastIndex = 0;
      body = body.replace(EDIT_RE, ' ');
    }
    EDIT_RE.lastIndex = 0;

    // Attachments referenced in this message.
    const refs = [];
    for (const match of body.matchAll(ATTACHMENT_RE)) {
      const ref = match[1].trim();
      if (ref) refs.push(ref);
    }
    body = body.replace(ATTACHMENT_RE, ' ');

    // Media placeholders such as "Imatge omesa" / "vídeo omès".
    const omitted = [];
    for (const match of body.matchAll(OMITTED_RE)) {
      omitted.push(cleanDisplay(match[1]));
    }
    body = body.replace(OMITTED_RE, ' ');

    // "file.pdf • ‎3 pàgines ‎" is generated by WhatsApp, not a caption.
    const docMeta = DOC_METADATA_RE.exec(body);
    if (docMeta && refs.length > 0) {
      const prefix = cleanDisplay(docMeta[1]);
      const refNames = new Set(refs.map((ref) => cleanDisplay(baseNameOf(ref))));
      if (refNames.has(prefix) || refNames.size === 1) body = '';
    }

    let textClean = cleanDisplay(body);
    // Some document messages repeat only the filename as text; treat it as metadata.
    if (refs.length > 0 && omitted.length === 0) {
      const refNames = new Set(refs.flatMap((ref) => [cleanDisplay(baseNameOf(ref)), cleanDisplay(ref)]));
      if (refNames.has(textClean)) textClean = '';
    }
    const sender = cleanSender(entry.senderRaw);
    const isDeleted = DELETED_RE.test(textClean) && refs.length === 0 && omitted.length === 0;
    const isSystem =
      !isDeleted &&
      refs.length === 0 &&
      omitted.length === 0 &&
      ((groupSender && sender === groupSender) ||
        (entry.startedWithLrm && SYSTEM_RE.test(textClean)));

    const media = [];
    for (const ref of refs) {
      const name = baseNameOf(ref);
      const kind = mediaKind(ref);
      const found = resolveFile(ref);
      if (found) {
        media.push({ kind, name, ref, file: found.file, size: found.size });
      } else {
        media.push({ kind, name, ref, missing: true });
      }
    }
    for (const label of omitted) {
      const lower = label.toLowerCase();
      let kind = 'omitted';
      if (lower.startsWith('imatge')) kind = 'image';
      else if (lower.startsWith('vídeo') || lower.startsWith('video')) kind = 'video';
      else if (lower.startsWith('gif')) kind = 'gif';
      else if (lower.startsWith('adhesiu') || lower.startsWith('sticker')) kind = 'sticker';
      else if (lower.startsWith('àudio') || lower.startsWith('audio')) kind = 'audio';
      media.push({ omitted: true, kind, label });
    }

    if (isSystem) {
      messages.push({
        ts: entry.ts,
        date: entry.isoDate,
        time: entry.clock,
        kind: 'system',
        text: textClean,
      });
      continue;
    }

    if (!senderIndex.has(sender)) {
      senderIndex.set(sender, senderNames.length);
      senderNames.push(sender);
    }
    const senderId = senderIndex.get(sender);
    counts.set(senderId, (counts.get(senderId) || 0) + 1);

    const message = {
      ts: entry.ts,
      date: entry.isoDate,
      time: entry.clock,
      kind: isDeleted ? 'deleted' : media.length ? 'media' : 'text',
      sender: senderId,
      text: isDeleted ? textClean || 'Aquest missatge s\'ha suprimit.' : textClean,
      media,
      edited,
    };
    if (isDeleted) message.deleted = true;
    messages.push(message);
  }

  // Build final participant list sorted by message count (desc), then name.
  const order = senderNames
    .map((name, id) => ({ name, id, count: counts.get(id) || 0 }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ca'));
  const participants = [];
  const remap = new Map();
  for (const p of order) {
    remap.set(p.id, participants.length);
    participants.push({ id: p.id, name: p.name, count: p.count });
  }
  for (const m of messages) {
    if (typeof m.sender === 'number') m.sender = remap.get(m.sender);
  }
  participants.forEach((p, i) => {
    p.id = i;
  });

  const byKind = { text: 0, media: 0, system: 0, deleted: 0 };
  let missingAttachments = 0;
  let availableAttachments = 0;
  let omittedMedia = 0;
  const days = new Set();
  let firstTs = Infinity;
  let lastTs = -Infinity;
  for (const m of messages) {
    byKind[m.kind] = (byKind[m.kind] || 0) + 1;
    days.add(m.date);
    if (m.ts < firstTs) firstTs = m.ts;
    if (m.ts > lastTs) lastTs = m.ts;
    for (const att of m.media || []) {
      if (att.omitted) omittedMedia += 1;
      else if (att.missing) missingAttachments += 1;
      else availableAttachments += 1;
    }
  }

  return {
    messages,
    participants,
    groupName: groupName || null,
    stats: {
      messages: messages.length,
      byKind,
      userMessages: byKind.text + byKind.media + byKind.deleted,
      participants: participants.length,
      days: days.size,
      availableAttachments,
      missingAttachments,
      omittedMedia,
      firstTs: Number.isFinite(firstTs) ? firstTs : null,
      lastTs: Number.isFinite(lastTs) ? lastTs : null,
    },
  };
}

/** Generate a short preview line for a normalized message. */
export function previewForMessage(message, mediaMeta = {}) {
  if (!message) return '';
  if (message.kind === 'deleted') return 'Missatge suprimit';
  const first = message.media?.[0];
  const text = (message.text || '').replace(/\s+/g, ' ').trim();
  if (text) return text.length > 120 ? `${text.slice(0, 117)}…` : text;
  if (first) {
    if (first.omitted) return first.label;
    const info = mediaMeta[first.stored];
    const kind = info?.kind || first.kind || 'document';
    const labels = {
      image: 'Imatge',
      sticker: 'Adhesiu',
      video: 'Vídeo',
      gif: 'GIF',
      audio: 'Àudio',
      document: 'Document',
    };
    const label = labels[kind] || 'Fitxer';
    return info?.name ? `${label}: ${info.name}` : label;
  }
  if (message.kind === 'system') return message.text || '';
  return '';
}
