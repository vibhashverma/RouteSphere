import { pool } from '../db/pool.js';
import { log } from '../lib/logger.js';
import { workerLoop } from './handlers.js';

const signal = { stopped: false };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { log.info('worker stopping', { s }); signal.stopped = true; });
log.info('worker started');
workerLoop(signal).then(() => pool.end()).then(() => process.exit(0));
