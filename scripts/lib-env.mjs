import fs from 'node:fs';

/** Minimal .env reader for local scripts (values stay out of source control). */
export function loadEnv() {
  const out = {};
  for (const line of fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return { ...out, ...process.env };
}
export const API = 'http://localhost:4000/api/v1';
export const TRK = 'http://localhost:8001';
export const ROUTE = 'http://localhost:8002';
const j = (r) => r.json();
export async function login(email, password = 'Passw0rd!demo') {
  return (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then(j)).data.accessToken;
}
export async function call(token, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}
export async function newVehicle(token, prefix = 'INC') {
  const r = await call(token, 'POST', '/fleet/vehicles', { plate: prefix + Date.now().toString(36).toUpperCase(), type: 'van', capacityKg: 500 });
  return r.body.data;
}
export const trkPost = (key, body) => fetch(TRK + '/v1/events', { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-key': key }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
export const trkGet = (key, p) => fetch(TRK + p, { headers: { 'x-internal-key': key } }).then(async (r) => ({ status: r.status, body: await r.json() }));
