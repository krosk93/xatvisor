import zlib from 'node:zlib';

function crc32(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer) >>> 0;
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Minimal ZIP writer (stored entries) for tests. Supports arbitrary entry names
 * and external attributes so malicious archives (path traversal, symlinks) can
 * be built without third-party tooling.
 *
 * @param {Array<{name: string, data?: string|Buffer, attrs?: number, utf8Flag?: boolean, extra?: Buffer}>} entries
 */
export function makeZip(entries) {
  const now = new Date(2025, 0, 1, 12, 0, 0);
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() / 2) & 0x1f);
  const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = entry.data === undefined ? Buffer.alloc(0) : Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(dataBuf);
    const flags = entry.utf8Flag === false ? 0 : 0x0800;
    const extra = entry.extra || Buffer.alloc(0);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(extra.length, 28);
    localChunks.push(local, nameBuf, extra, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(entry.attrs ? entry.attrs >>> 0 : 0, 38);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBuf, extra);

    offset += local.length + nameBuf.length + extra.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

export const SYMLINK_ATTRS = (0o120777 * 0x10000) >>> 0;
export const DIRECTORY_ATTRS = (0o040755 * 0x10000) >>> 0;

/** Synthetic export used across tests. Contains no real chat content. */
export const SAMPLE_FILES = {
  photo: 'media/00000001-PHOTO-2025-02-01-09-04-00.jpg',
  sticker: 'media/00000002-STICKER-2025-02-01-09-05-00.webp',
  pdf: 'media/Informe.pdf',
  audio: 'media/AUDIO-2025-02-01-09-20-00.opus',
  gif: 'media/GIF-2025-02-01-09-21-00.mp4',
};

export function sampleChatText() {
  return [
    '[1/2/25 09:00:00] Grup Exemple: \u200eEls missatges i les trucades estan xifrats d\'extrem a extrem.',
    '[1/2/25 09:00:02] Grup Exemple: \u200eEt donem la benvinguda al grup: Grup Exemple',
    '[1/2/25 09:00:05] ~\u202fAnna: \u200e~\u202fAnna ha creat aquest grup.',
    '[1/2/25 09:01:00] ~\u202fAnna: Bon dia! *important* _aviat_ ~adéu~ https://example.com',
    '[1/2/25 09:02:00] ~\u202fBernat: Primera línia',
    'Segona línia',
    '',
    'Quarta línia \u200e<Aquest missatge s\'ha editat>',
    '\u200e[1/2/25 09:03:00] ~\u202fD:Nom: Hola amb dos punts',
    '[1/2/25 09:04:00] ~\u202fAnna: Mira això \u200e<adjunt: 00000001-PHOTO-2025-02-01-09-04-00.jpg>',
    '[1/2/25 09:05:00] ~\u202fBernat: \u200e<adjunt: 00000002-STICKER-2025-02-01-09-05-00.webp>',
    '[1/2/25 09:06:00] ~\u202fAnna: Informe.pdf • \u200e2 pàgines \u200e<adjunt: Informe.pdf>',
    '[1/2/25 09:07:00] ~\u202fBernat: fitxer perdut \u200e<adjunt: no-existeix.pdf>',
    '\u200e[1/2/25 09:08:00] ~\u202fAnna: \u200eImatge omesa',
    '[1/2/25 09:09:00] ~\u202fBernat: Mira \u200evídeo omès',
    '[1/2/25 09:10:00] ~\u202fAnna: \u200eAquest missatge s\'ha suprimit.',
    '[1/2/25 09:11:00] ~\u202fAnna: \u200eEl teu codi de seguretat amb \u202a+34\u00a0600\u00a000\u00a000\u00a000\u202c ha canviat.',
    '[1/2/25 09:12:00] ~\u202fAnna: \u200eENQUESTA:',
    'Quin dia?',
    '\u200eOPCIÓ: Dilluns (2 vots)',
    '[1/2/25 09:13:00] ~\u202fAnna: \u200eAbre este enlace para unirte a mi grupo de WhatsApp: https://chat.whatsapp.com/EXEMPLE',
    '[1/2/25 09:14:00] ~\u202fAnna: <span style="opacity: 0;">text amagat</span>',
    '[1/2/25 09:15:00] ~\u202fAnna:',
    '[1/2/25 09:16:00] ~\u202fBernat: \u200e<adjunt: 00000003-AUDIO-2025-02-01-09-20-00.opus>',
    '[1/2/25 09:17:00] ~\u202fAnna: \u200e<adjunt: 00000004-GIF-2025-02-01-09-21-00.mp4>',
    '[1/2/25 09:18:00] ~\u202fAnna: mira https://example.com/ruta_(x) fi.',
    ''
  ].join('\r\n');
}

export function sampleZipEntries(prefix = 'WhatsApp Chat - Exemple/') {
  return [
    { name: prefix, attrs: DIRECTORY_ATTRS },
    { name: `${prefix}_chat.txt`, data: sampleChatText() },
    { name: `${prefix}00000001-PHOTO-2025-02-01-09-04-00.jpg`, data: Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3, 4]) },
    { name: `${prefix}00000002-STICKER-2025-02-01-09-05-00.webp`, data: 'RIFFxxxxWEBP' },
    { name: `${prefix}Informe.pdf`, data: '%PDF-1.4\n% exemple\n' },
    { name: `${prefix}00000003-AUDIO-2025-02-01-09-20-00.opus`, data: 'OggS-exemple' },
    { name: `${prefix}00000004-GIF-2025-02-01-09-21-00.mp4`, data: 'fake-mp4' },
    { name: `${prefix}no-referenciat.html`, data: '<script>alert(1)</script>' },
    { name: 'altra-carpeta/ignorat.txt', data: 'no és el xat' },
    { name: '__MACOSX/._junk', data: 'junk' },
    { name: `${prefix}.DS_Store`, data: 'junk' },
  ];
}

export function makeSampleZip(prefix = 'WhatsApp Chat - Exemple/') {
  return makeZip(sampleZipEntries(prefix));
}
