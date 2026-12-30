import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanDisplay,
  looksLikeChatText,
  mediaKind,
  parseChatText,
  previewForMessage,
} from '../src/parser.js';
import { SAMPLE_FILES, sampleChatText } from './helpers.js';

const fakeFiles = new Map([
  ['00000001-PHOTO-2025-02-01-09-04-00.jpg', { file: SAMPLE_FILES.photo, size: 8 }],
  ['00000002-STICKER-2025-02-01-09-05-00.webp', { file: SAMPLE_FILES.sticker, size: 12 }],
  ['Informe.pdf', { file: SAMPLE_FILES.pdf, size: 21 }],
  ['00000003-AUDIO-2025-02-01-09-20-00.opus', { file: SAMPLE_FILES.audio, size: 11 }],
  ['00000004-GIF-2025-02-01-09-21-00.mp4', { file: SAMPLE_FILES.gif, size: 8 }],
]);

function parseSample() {
  return parseChatText(sampleChatText(), {
    resolveFile: (ref) => fakeFiles.get(ref.split('/').pop()) || null,
  });
}

test('parses the primary export format with system, text, media, deleted and omitted messages', () => {
  const parsed = parseSample();
  const m = parsed.messages;

  assert.equal(parsed.groupName, 'Grup Exemple');
  assert.equal(parsed.stats.byKind.system, 4);
  assert.equal(parsed.stats.byKind.deleted, 1);
  assert.equal(parsed.stats.availableAttachments, 5);
  assert.equal(parsed.stats.missingAttachments, 1);
  assert.equal(parsed.stats.omittedMedia, 2);
  assert.equal(parsed.stats.participants, 3);

  // Names are cleaned; the participant who has a colon in the name is preserved.
  const names = parsed.participants.map((p) => p.name);
  assert.deepEqual(new Set(names), new Set(['Anna', 'Bernat', 'D:Nom']));
  assert.equal(names[names.indexOf('D:Nom')], 'D:Nom');

  // System notices (encryption, welcome, group created, security code) are centralized.
  assert.equal(m[0].kind, 'system');
  assert.match(m[0].text, /xifrats/);
  assert.equal(m[1].kind, 'system');
  assert.equal(m[2].kind, 'system');
  const security = m.find((x) => x.kind === 'system' && x.text.includes('codi de seguretat'));
  assert.ok(security);
  assert.ok(!/[‪‫‬‭‮‍‎‏]/.test(security.text));

  // Multiline + edited marker.
  const multiline = m.find((x) => x.text.startsWith('Primera línia'));
  assert.ok(multiline);
  assert.equal(multiline.text, 'Primera línia\nSegona línia\n\nQuarta línia');
  assert.equal(multiline.edited, true);
  assert.equal(multiline.sender, parsed.participants.find((p) => p.name === 'Bernat').id);

  // Timestamps are wall-clock pseudo-UTC.
  assert.equal(multiline.date, '2025-02-01');
  assert.equal(multiline.time, '09:02');
  assert.equal(multiline.ts, Date.UTC(2025, 1, 1, 9, 2, 0));

  // Sender with colon in the name.
  const colon = m.find((x) => x.text === 'Hola amb dos punts');
  assert.ok(colon);
  assert.equal(parsed.participants[colon.sender].name, 'D:Nom');

  // Text formatting markers are preserved for the client formatter.
  const rich = m.find((x) => x.text.startsWith('Bon dia!'));
  assert.match(rich.text, /\*important\* _aviat_ ~adéu~ https:\/\/example\.com/);
});

test('extracts attachments, strips generated document metadata, and marks missing/omitted media', () => {
  const parsed = parseSample();
  const m = parsed.messages;

  const photo = m.find((x) => x.text === 'Mira això');
  assert.ok(photo);
  assert.equal(photo.kind, 'media');
  assert.equal(photo.media.length, 1);
  assert.equal(photo.media[0].kind, 'image');
  assert.equal(photo.media[0].file, SAMPLE_FILES.photo);
  assert.equal(photo.media[0].stored, undefined);
  assert.equal(photo.media[0].missing, undefined);

  const hasMedia = (x, fn) => (x.media || []).some(fn);

  const sticker = m.find((x) => hasMedia(x, (a) => a.kind === 'sticker'));
  assert.ok(sticker);
  assert.equal(sticker.text, '');
  assert.equal(sticker.kind, 'media');

  // "Informe.pdf • ‎2 pàgines ‎<adjunt: Informe.pdf>" -> no caption, just the document.
  const pdf = m.find((x) => hasMedia(x, (a) => a.file === SAMPLE_FILES.pdf));
  assert.ok(pdf);
  assert.equal(pdf.text, '');
  assert.equal(pdf.media[0].kind, 'document');

  const missing = m.find((x) => x.text === 'fitxer perdut');
  assert.ok(missing);
  assert.equal(missing.kind, 'media');
  assert.equal(missing.media[0].missing, true);
  assert.equal(missing.media[0].name, 'no-existeix.pdf');

  const omittedImage = m.find((x) => hasMedia(x, (a) => a.omitted && a.label === 'Imatge omesa'));
  assert.ok(omittedImage);
  assert.equal(omittedImage.text, '');
  assert.equal(omittedImage.kind, 'media');

  const omittedVideo = m.find((x) => hasMedia(x, (a) => a.omitted && a.label === 'vídeo omès'));
  assert.ok(omittedVideo);
  assert.equal(omittedVideo.text, 'Mira');

  // GIF and audio classification based on filename tokens.
  const audio = m.find((x) => hasMedia(x, (a) => a.kind === 'audio' && !a.omitted));
  assert.ok(audio);
  const gif = m.find((x) => hasMedia(x, (a) => a.kind === 'gif' && !a.omitted));
  assert.ok(gif);
});

test('deleted, poll, invite and raw HTML messages are classified safely', () => {
  const parsed = parseSample();
  const m = parsed.messages;

  const deleted = m.filter((x) => x.kind === 'deleted');
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].deleted, true);
  assert.match(deleted[0].text, /suprimit/);

  // Polls are user content, not system notices, even though they start with LRM.
  const poll = m.find((x) => x.kind === 'text' && x.text.startsWith('ENQUESTA:'));
  assert.ok(poll);
  assert.match(poll.text, /Quin dia\?\nOPCIÓ: Dilluns \(2 vots\)/);

  // Invite links are user content too.
  const invite = m.find((x) => x.kind === 'text' && x.text.includes('whatsapp.com'));
  assert.ok(invite);

  // Raw HTML must stay text; the parser does not interpret it.
  const html = m.find((x) => x.text.includes('<span style='));
  assert.ok(html);
  assert.equal(html.kind, 'text');

  // Empty message remains a text message with empty text.
  const empty = m.find((x) => x.kind === 'text' && x.text === '' && !x.media.length);
  assert.ok(empty);
});

test('supports comma/hyphen variants, AM/PM, 4-digit years, seconds and month-first detection', () => {
  const dayFirst = parseChatText(
    [
      '[2/1/25 08:05] Anna: sense segons',
      '[2/1/2025, 8:05:09 p. m.] Anna: amb segons i pm',
      '2/1/25, 08:05 - Bernat: variant amb guionet',
      '[15/1/25 00:00:00] Anna: dia inequívoc',
    ].join('\n'),
  );
  assert.equal(dayFirst.messages.length, 4);
  assert.equal(dayFirst.messages[0].date, '2025-01-02');
  assert.equal(dayFirst.messages[0].time, '08:05');
  assert.equal(dayFirst.messages[1].date, '2025-01-02');
  assert.equal(dayFirst.messages[1].time, '20:05');
  assert.equal(dayFirst.messages[2].text, 'variant amb guionet');
  assert.equal(dayFirst.messages[2].date, '2025-01-02');
  assert.equal(dayFirst.messages[3].date, '2025-01-15');

  const monthFirst = parseChatText(
    ['[2/15/25 10:30:00] Alex: data amb mes primer', '[2/16/25 10:31:00] Alex: una altra'].join('\n'),
  );
  assert.equal(monthFirst.messages[0].date, '2025-02-15');
  assert.equal(monthFirst.messages[1].date, '2025-02-16');

  const am = parseChatText('[2/15/25 12:05:00 a. m.] Alex: mitjanit').messages[0];
  assert.equal(am.time, '00:05');
  const pm = parseChatText('[2/15/25 12:05:00 p. m.] Alex: migdia').messages[0];
  assert.equal(pm.time, '12:05');
});

test('invalid date-like lines are treated as continuations instead of inventing messages', () => {
  const parsed = parseChatText(
    ['[28/2/25 10:00:00] Anna: missatge vàlid', '[99/99/99 99:99:99] Anna: això no és una data', 'segona línia'].join('\n'),
  );
  assert.equal(parsed.messages.length, 1);
  assert.match(parsed.messages[0].text, /això no és una data/);
  assert.equal(parsed.messages[0].date, '2025-02-28');
});

test('group discovery handles one-to-one chats without system notices', () => {
  const parsed = parseChatText(
    ['[1/2/25 09:00:00] ~\u202fAnna: Hola', '[1/2/25 09:01:00] ~\u202fBernat: Ei'].join('\n'),
  );
  assert.equal(parsed.groupName, null);
  assert.equal(parsed.participants.length, 2);
  assert.equal(parsed.stats.byKind.system, 0);
});

test('mediaKind uses filename tokens as well as extensions', () => {
  assert.equal(mediaKind('00012345-PHOTO-2025-01-01-10-00-00.jpg'), 'image');
  assert.equal(mediaKind('00012345-STICKER-2025-01-01-10-00-00.webp'), 'sticker');
  assert.equal(mediaKind('00012345-GIF-2025-01-01-10-00-00.mp4'), 'gif');
  assert.equal(mediaKind('00012345-VIDEO-2025-01-01-10-00-00.mp4'), 'video');
  assert.equal(mediaKind('00012345-AUDIO-2025-01-01-10-00-00.opus'), 'audio');
  assert.equal(mediaKind('document.pdf'), 'document');
  assert.equal(mediaKind('notes.zip'), 'document');
  assert.equal(mediaKind('photo.webp'), 'sticker');
});

test('cleanDisplay removes bidi artefacts and contact prefixes', () => {
  assert.equal(cleanDisplay('~\u202fAnna\u200e'), 'Anna');
  assert.equal(cleanDisplay('\u202a+00\u00a0123\u202c'), '+00\u00a0123');
});

test('looksLikeChatText detects exports and rejects plain text files', () => {
  assert.equal(looksLikeChatText(sampleChatText()), true);
  assert.equal(looksLikeChatText('Això només és un fitxer de notes.\nRes a veure amb un xat.'), false);
  assert.equal(looksLikeChatText('[1/2/25 09:00:00] Anna: només una línia'), true);
});

test('previewForMessage summarises text, deleted and media messages', () => {
  assert.equal(previewForMessage({ kind: 'deleted', text: 'x' }), 'Missatge suprimit');
  assert.equal(previewForMessage({ kind: 'text', text: '  Hola   món  ' }), 'Hola món');
  assert.equal(
    previewForMessage({ kind: 'media', text: '', media: [{ stored: 'm0001.jpg' }] }, { 'm0001.jpg': { kind: 'image', name: 'foto.jpg' } }),
    'Imatge: foto.jpg',
  );
  assert.equal(
    previewForMessage({ kind: 'media', text: '', media: [{ omitted: true, label: 'Imatge omesa' }] }, {}),
    'Imatge omesa',
  );
});
