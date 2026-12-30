import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { cleanupStaleUploads, ensureDataDirs } from './store.js';

async function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    console.error(`[xatvisor] ${error.message}`);
    process.exit(1);
  }

  await ensureDataDirs(config.dataDir);
  await cleanupStaleUploads(config.dataDir);

  const app = createApp(config);
  const server = app.listen(config.port, config.host, () => {
    console.log(`[xatvisor] Visor de xats de WhatsApp escoltant a http://${config.host}:${config.port}`);
    console.log(`[xatvisor] Directori de dades: ${config.dataDir}`);
    console.log(`[xatvisor] Límit de pujada: ${config.maxUploadMb} MB · extracció: ${config.maxExtractMb} MB · fitxers: ${config.maxFiles}`);
    if (config.generatedSecret) {
      console.warn('[xatvisor] SESSION_SECRET no està definit; s\'ha generat un secret temporal. Les sessions es tancaran en reiniciar el contenidor.');
    }
  });

  // Large ZIP uploads may take several minutes on slow connections.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;

  const shutdown = (signal) => {
    console.log(`[xatvisor] ${signal} rebut; tancant...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('[xatvisor] Error fatal en iniciar el servidor:', error);
  process.exit(1);
});
