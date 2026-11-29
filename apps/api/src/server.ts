import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { log } from './lib/logger.js';

const server = createApp().listen(config.port, () => log.info('api listening', { port: config.port, env: config.env }));

// graceful shutdown: stop accepting, drain in-flight requests, close the pool
let closing = false;
async function shutdown(sig: string) {
  if (closing) return;
  closing = true;
  log.info('shutting down', { sig });
  const t = setTimeout(() => process.exit(1), 10_000);
  server.close(async () => { await pool.end().catch(() => {}); clearTimeout(t); process.exit(0); });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
