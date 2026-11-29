import { config } from '../config.js';

const SENSITIVE = /password|token|authorization|secret|key/i;
function redact(o: unknown): unknown {
  if (Array.isArray(o)) return o.map(redact);
  if (o && typeof o === 'object') {
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, SENSITIVE.test(k) ? '[redacted]' : redact(v)]));
  }
  return o;
}
function emit(level: string, msg: string, extra?: Record<string, unknown>) {
  if (config.isTest && level !== 'error') return;
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...(redact(extra) as object) }));
}
export const log = {
  info: (m: string, e?: Record<string, unknown>) => emit('info', m, e),
  warn: (m: string, e?: Record<string, unknown>) => emit('warn', m, e),
  error: (m: string, e?: Record<string, unknown>) => emit('error', m, e),
};
