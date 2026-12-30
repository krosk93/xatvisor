import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import compression from 'compression';
import multer from 'multer';
import {
  SESSION_COOKIE,
  createAuth,
  createLoginLimiter,
  parseCookies,
} from './auth.js';
import { HttpError } from './errors.js';
import { importZip, normaliseUploadName, randomUploadName } from './importer.js';
import {
  chatDirPath,
  chatsDir,
  deleteChat,
  ensureDataDirs,
  getChat,
  getMeta,
  listChats,
  renameChat,
  tmpDir,
  validateChatId,
} from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function contentDisposition(type, filename) {
  const name = String(filename || 'fitxer');
  const ascii = name
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .slice(0, 180) || 'fitxer';
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function isInlineMime(mime) {
  const value = String(mime || '').toLowerCase();
  if (value.startsWith('image/svg')) return false;
  return (
    value.startsWith('image/') ||
    value.startsWith('audio/') ||
    value.startsWith('video/') ||
    value === 'application/pdf'
  );
}

export function createApp(config, { logger = console } = {}) {
  // Ensure directories exist synchronously so multer can rely on them even
  // before the server starts (tests create the app directly).
  fs.mkdirSync(chatsDir(config.dataDir), { recursive: true });
  fs.mkdirSync(tmpDir(config.dataDir), { recursive: true });

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  const auth = createAuth(config);
  const limiter = createLoginLimiter();

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, tmpDir(config.dataDir)),
      filename: (_req, _file, cb) => cb(null, randomUploadName()),
    }),
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
      fields: 6,
      parts: 10,
      fieldSize: 16 * 1024,
    },
    fileFilter: (_req, file, cb) => {
      const name = normaliseUploadName(file.originalname || '');
      if (!/\.zip$/i.test(name)) {
        cb(new HttpError(400, 'Només es poden pujar fitxers .zip.', 'NOT_A_ZIP'));
        return;
      }
      cb(null, true);
    },
  });

  // ---------- global middleware ----------
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const isMedia = /^\/api\/chats\/[^/]+\/media\//.test(req.path);
    if (!isMedia) res.setHeader('Content-Security-Policy', CSP);
    next();
  });
  app.use(compression({ threshold: 1024 }));
  app.use(express.json({ limit: '8kb' }));

  // ---------- public routes ----------
  app.get('/healthz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, service: 'whatsapp-chat-viewer' });
  });

  app.get('/favicon.svg', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'favicon.svg'));
  });
  app.get('/styles.css', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'styles.css'));
  });
  app.get('/login.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'login.js'));
  });

  app.get('/login', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    if (auth.verifySession(cookies[SESSION_COOKIE])) {
      res.redirect(302, '/');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(PUBLIC_DIR, 'login.html'));
  });

  app.post('/api/login', (req, res, next) => {
    try {
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      const state = limiter.check(ip);
      if (state.blocked) {
        res.setHeader('Retry-After', String(state.retryAfter));
        res.setHeader('Cache-Control', 'no-store');
        res.status(429).json({
          error: 'Massa intents fallits. Torna-ho a provar més tard.',
          code: 'RATE_LIMITED',
        });
        return;
      }
      const password = req.body?.password;
      if (typeof password !== 'string' || !auth.verifyPassword(password)) {
        const after = limiter.fail(ip);
        res.setHeader('Cache-Control', 'no-store');
        if (after.blocked) {
          res.setHeader('Retry-After', String(after.retryAfter));
          res.status(429).json({
            error: 'Massa intents fallits. Torna-ho a provar més tard.',
            code: 'RATE_LIMITED',
          });
          return;
        }
        res.status(401).json({ error: 'Contrasenya incorrecta.', code: 'INVALID_PASSWORD' });
        return;
      }
      limiter.success(ip);
      const { token, maxAgeSeconds } = auth.issueSession();
      res.setHeader('Set-Cookie', auth.sessionCookie(req, token, maxAgeSeconds));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/logout', (req, res) => {
    res.setHeader('Set-Cookie', auth.clearCookie(req));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  // ---------- authentication gate ----------
  const requireAuth = (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const session = auth.verifySession(cookies[SESSION_COOKIE]);
    if (!session) {
      res.setHeader('Cache-Control', 'no-store');
      if (req.path.startsWith('/api/')) {
        res.status(401).json({ error: 'Cal iniciar sessió.', code: 'UNAUTHENTICATED' });
      } else {
        res.redirect(302, '/login');
      }
      return;
    }
    req.session = session;
    next();
  };
  app.use(requireAuth);

  // CSRF protection for protected state-changing API calls: cross-site pages
  // cannot attach this custom header without CORS, and we do not enable CORS.
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (req.get('X-Requested-With') !== 'xatvisor') {
        next(new HttpError(403, 'Petició no permesa.', 'CSRF_CHECK_FAILED'));
        return;
      }
    }
    next();
  });

  // ---------- static app shell (authenticated) ----------
  app.use(
    express.static(PUBLIC_DIR, {
      index: false,
      redirect: false,
      dotfiles: 'ignore',
      setHeaders(res) {
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  // ---------- API ----------
  app.get('/api/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      maxUploadMb: config.maxUploadMb,
      maxExtractMb: config.maxExtractMb,
      maxFiles: config.maxFiles,
    });
  });

  app.get('/api/chats', async (_req, res) => {
    const chats = await listChats(config.dataDir);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ chats });
  });

  app.get('/api/chats/:id', async (req, res) => {
    const chat = await getChat(config.dataDir, req.params.id);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.json(chat);
  });

  app.post('/api/chats', (req, res, next) => {
    upload.single('file')(req, res, (uploadError) => {
      if (uploadError) {
        if (uploadError instanceof multer.MulterError) {
          if (uploadError.code === 'LIMIT_FILE_SIZE') {
            next(
              new HttpError(
                413,
                `El ZIP supera la mida màxima permesa (${config.maxUploadMb.toLocaleString('ca-ES')} MB).`,
                'FILE_TOO_LARGE',
              ),
            );
            return;
          }
          next(new HttpError(400, 'No s\'ha pogut rebre el fitxer ZIP.', 'UPLOAD_ERROR'));
          return;
        }
        next(uploadError);
        return;
      }
      if (!req.file) {
        next(new HttpError(400, 'Selecciona un fitxer ZIP per pujar.', 'NO_FILE'));
        return;
      }

      (async () => {
        try {
          const rawTitle = typeof req.body?.title === 'string' ? req.body.title : '';
          const chat = await importZip({
            zipPath: req.file.path,
            originalName: req.file.originalname,
            providedTitle: rawTitle,
            config,
          });
          res.status(201).json({ chat });
        } finally {
          if (req.file?.path) {
            await fsp.rm(req.file.path, { force: true }).catch(() => {});
          }
        }
      })().catch(next);
    });
  });

  app.patch('/api/chats/:id', async (req, res) => {
    const chat = await renameChat(config.dataDir, req.params.id, req.body?.title);
    res.json({ chat });
  });

  app.delete('/api/chats/:id', async (req, res) => {
    await deleteChat(config.dataDir, req.params.id);
    res.json({ ok: true });
  });

  app.get('/api/chats/:id/media/:file', async (req, res, next) => {
    try {
      const id = validateChatId(req.params.id);
      const stored = req.params.file;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,64}$/.test(stored) || stored.includes('..')) {
        throw new HttpError(404, 'Fitxer no trobat.', 'MEDIA_NOT_FOUND');
      }
      const meta = await getMeta(config.dataDir, id);
      const mediaInfo = meta.media && Object.hasOwn(meta.media, stored) ? meta.media[stored] : null;
      if (!mediaInfo) throw new HttpError(404, 'Fitxer no trobat.', 'MEDIA_NOT_FOUND');

      const absPath = path.join(chatDirPath(config.dataDir, id), 'media', stored);
      try {
        await fsp.access(absPath);
      } catch {
        throw new HttpError(404, 'Fitxer no disponible.', 'MEDIA_NOT_FOUND');
      }

      const forceDownload = req.query.download === '1' || req.query.download === 'true';
      const inline = !forceDownload && isInlineMime(mediaInfo.mime);
      const type = inline ? 'inline' : 'attachment';
      res.setHeader('Content-Type', mediaInfo.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', contentDisposition(type, mediaInfo.name || stored));
      res.setHeader('Cache-Control', 'private, no-cache');
      res.sendFile(
        absPath,
        {
          dotfiles: 'deny',
          acceptRanges: true,
          headers: {
            'X-Content-Type-Options': 'nosniff',
          },
        },
        (err) => {
          if (err && !res.headersSent) next(err);
        },
      );
    } catch (error) {
      next(error);
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Recurs no trobat.', code: 'NOT_FOUND' });
  });

  // ---------- SPA fallback ----------
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
      return;
    }
    next(new HttpError(404, 'Recurs no trobat.', 'NOT_FOUND'));
  });

  // ---------- error handler ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (res.headersSent) {
      res.destroy?.();
      return;
    }
    let status = 500;
    let message = 'Error intern del servidor.';
    let code = 'INTERNAL_ERROR';

    if (err instanceof HttpError) {
      status = err.status;
      message = err.message;
      code = err.code;
    } else if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400))) {
      status = 400;
      message = 'El cos de la petició no és JSON vàlid.';
      code = 'INVALID_JSON';
    } else if (err && err.type === 'entity.too.large') {
      status = 413;
      message = 'La petició és massa gran.';
      code = 'PAYLOAD_TOO_LARGE';
    } else {
      logger.error('[error]', err);
    }

    if (req.path.startsWith('/api/')) {
      res.status(status).json({ error: message, code });
    } else {
      res.status(status).type('text/plain; charset=utf-8').send(message);
    }
  });

  return app;
}
