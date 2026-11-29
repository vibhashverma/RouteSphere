/**
 * API client. Access token lives in memory (+ sessionStorage for reloads); the refresh token in localStorage.
 * Trade-off (see DECISIONS.md): an httpOnly cookie would be safer against XSS; localStorage keeps the demo
 * independent of cookie/CORS configuration. All authorization is enforced by the API, never here.
 */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000') + '/api/v1';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: { path: string; message: string }[], public requestId?: string) {
    super(message);
  }
}

export interface SessionUser { id: string; role: Role; email: string; name: string; warehouseId: string | null }
export type Role = 'dispatcher' | 'driver' | 'warehouse_operator' | 'customer' | 'fleet_admin';

let access: string | null = null;
const isBrowser = typeof window !== 'undefined';
export const session = {
  get token() { if (!access && isBrowser) access = sessionStorage.getItem('rs_access'); return access; },
  get user(): SessionUser | null { if (!isBrowser) return null; try { return JSON.parse(sessionStorage.getItem('rs_user') ?? 'null'); } catch { return null; } },
  set(a: string, r: string, u: SessionUser) { access = a; sessionStorage.setItem('rs_access', a); sessionStorage.setItem('rs_user', JSON.stringify(u)); localStorage.setItem('rs_refresh', r); },
  clear() { access = null; if (isBrowser) { sessionStorage.removeItem('rs_access'); sessionStorage.removeItem('rs_user'); localStorage.removeItem('rs_refresh'); } },
  get refresh() { return isBrowser ? localStorage.getItem('rs_refresh') : null; },
};

let refreshing: Promise<boolean> | null = null;
async function refresh(): Promise<boolean> {
  const rt = session.refresh;
  if (!rt) return false;
  refreshing ??= (async () => {
    try {
      const r = await fetch(`${API_URL}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) });
      if (!r.ok) return false;
      const { data } = await r.json();
      session.set(data.accessToken, data.refreshToken, data.user);
      return true;
    } catch { return false; } finally { setTimeout(() => (refreshing = null), 0); }
  })();
  return refreshing;
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<{ data: T; meta?: any }> {
  const run = () => fetch(API_URL + path, {
    method: opts.method ?? 'GET',
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(session.token ? { authorization: `Bearer ${session.token}` } : {}), ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  let res: Response;
  try { res = await run(); } catch { throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.'); }
  if (res.status === 401 && !path.startsWith('/auth/') && (await refresh())) res = await run();
  if (res.status === 204) return { data: undefined as T };
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && isBrowser && !path.startsWith('/auth/')) { session.clear(); window.location.href = '/login'; }
    throw new ApiError(res.status, json?.error?.code ?? 'ERROR', json?.error?.message ?? 'Request failed', json?.error?.details, json?.error?.requestId);
  }
  return json;
}

export async function login(email: string, password: string) {
  const { data } = await api('/auth/login', { method: 'POST', body: { email, password } });
  session.set(data.accessToken, data.refreshToken, data.user);
  return data.user as SessionUser;
}
export async function logout() {
  const rt = session.refresh;
  if (rt) await api('/auth/logout', { method: 'POST', body: { refreshToken: rt } }).catch(() => {});
  session.clear();
}

/** Turn an ApiError into a user-facing message + per-field errors. */
export function describeError(e: unknown): { message: string; fields: Record<string, string> } {
  if (e instanceof ApiError) {
    const fields: Record<string, string> = {};
    e.details?.forEach?.((d) => { if (d.path) fields[d.path] = d.message; });
    return { message: e.code === 'VALIDATION_ERROR' ? 'Please correct the highlighted fields.' : e.message + (e.requestId && e.status >= 500 ? ` (ref ${e.requestId.slice(0, 8)})` : ''), fields };
  }
  return { message: 'Something went wrong. Please try again.', fields: {} };
}
