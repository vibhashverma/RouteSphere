import { randomUUID } from 'node:crypto';

export class UpstreamError extends Error {
  constructor(public service: string, public status: number | null, message: string, public body?: unknown) {
    super(message);
  }
}

export interface HttpOpts {
  service: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  /** Only retry when the call is safe to repeat (GET, or carries an idempotency key). */
  idempotent?: boolean;
  requestId?: string;
  /** Hard cap on TOTAL time across all attempts (added after INCIDENT 3: timeout x retries multiplied the caller's wait). */
  deadlineMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function httpJson<T = any>(url: string, o: HttpOpts): Promise<T> {
  const method = o.method ?? 'GET';
  const canRetry = o.idempotent ?? method === 'GET';
  const attempts = canRetry ? (o.retries ?? 2) + 1 : 1;
  let last: unknown;
  const started = Date.now();
  for (let i = 0; i < attempts; i++) {
    const left = o.deadlineMs === undefined ? Infinity : o.deadlineMs - (Date.now() - started);
    if (i > 0 && left <= 0) break;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), Math.max(50, Math.min(o.timeoutMs ?? 3000, left)));
    try {
      const res = await fetch(url, {
        method,
        signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-request-id': o.requestId ?? randomUUID(), ...o.headers },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
      });
      clearTimeout(t);
      const text = await res.text();
      const data = text ? safeJson(text) : null;
      if (res.ok) return data as T;
      const err = new UpstreamError(o.service, res.status, `${o.service} responded ${res.status}`, data);
      // 4xx (except 429) are caller errors: never retry.
      if (res.status !== 429 && res.status < 500) throw err;
      last = err;
      if (i < attempts - 1) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep(ra > 0 ? Math.min(ra * 1000, 2000) : backoff(i));
      }
    } catch (e) {
      clearTimeout(t);
      if (e instanceof UpstreamError && e.status && e.status < 500 && e.status !== 429) throw e;
      last = e instanceof UpstreamError ? e : new UpstreamError(o.service, null, `${o.service} unreachable or timed out`);
      if (i < attempts - 1) await sleep(backoff(i));
    }
  }
  throw last;
}

const backoff = (i: number) => 100 * 2 ** i + Math.random() * 50;
function safeJson(t: string) {
  try { return JSON.parse(t); } catch { return t; }
}
