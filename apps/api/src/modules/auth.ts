import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, tx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { authenticate, signAccess, type AuthUser } from '../lib/auth.js';
import { HttpError, unauthorized } from '../lib/errors.js';
import { body } from '../lib/validate.js';

export const authRouter = Router();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// Simple in-memory brute-force limiter (per email+ip). Production: Redis-backed.
const fails = new Map<string, { n: number; until: number }>();
const LIMIT = 8;
export const resetLoginLimiter = () => fails.clear();

const toUser = (r: any): AuthUser => ({ id: r.id, role: r.role, email: r.email, name: r.name, warehouseId: r.warehouse_id });

async function issueTokens(u: AuthUser, c = pool as any) {
  const refresh = randomBytes(32).toString('base64url');
  await c.query(`INSERT INTO refresh_tokens(user_id,token_hash,expires_at) VALUES ($1,$2, now() + ($3 || ' days')::interval)`,
    [u.id, sha(refresh), String(config.refreshTtlDays)]);
  return { accessToken: signAccess(u), refreshToken: refresh, expiresInSec: config.accessTtlMin * 60, user: u };
}

authRouter.post('/login', async (req, res) => {
  const { email, password } = body(req, z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }));
  const key = `${email.toLowerCase()}|${req.ip}`;
  const f = fails.get(key);
  if (f && f.n >= LIMIT && f.until > Date.now()) throw new HttpError(429, 'RATE_LIMITED', 'Too many failed attempts. Try again later.');
  const r = await pool.query('SELECT * FROM users WHERE lower(email)=lower($1) AND active', [email]);
  const u = r.rows[0];
  // compare against a dummy hash when user is unknown to keep timing similar
  const ok = await bcrypt.compare(password, u?.password_hash ?? '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi');
  if (!u || !ok) {
    fails.set(key, { n: (f?.n ?? 0) + 1, until: Date.now() + 60_000 });
    throw unauthorized('Invalid email or password');
  }
  fails.delete(key);
  const user = toUser(u);
  await audit(pool, user.id, 'auth.login', 'user', user.id, undefined, req.requestId);
  res.json({ data: await issueTokens(user) });
});

/** Refresh-token rotation with reuse detection: replaying a revoked token revokes the whole family. */
authRouter.post('/refresh', async (req, res) => {
  const { refreshToken } = body(req, z.object({ refreshToken: z.string().min(10).max(200) }));
  const out = await tx(async (c) => {
    const t = (await c.query('SELECT * FROM refresh_tokens WHERE token_hash=$1 FOR UPDATE', [sha(refreshToken)])).rows[0];
    if (!t) throw unauthorized('Invalid refresh token');
    if (t.revoked_at) {
      await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [t.user_id]);
      await audit(c, t.user_id, 'auth.refresh_reuse_detected', 'user', t.user_id, undefined, req.requestId);
      return { reuse: true as const };
    }
    if (new Date(t.expires_at) < new Date()) throw unauthorized('Refresh token expired');
    const u = (await c.query('SELECT * FROM users WHERE id=$1 AND active', [t.user_id])).rows[0];
    if (!u) throw unauthorized();
    await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE id=$1', [t.id]);
    return { reuse: false as const, tokens: await issueTokens(toUser(u), c) };
  });
  if (out.reuse) throw unauthorized('Refresh token reuse detected; all sessions revoked');
  res.json({ data: out.tokens });
});

authRouter.post('/logout', async (req, res) => {
  const { refreshToken } = body(req, z.object({ refreshToken: z.string().min(10).max(200) }));
  await pool.query('UPDATE refresh_tokens SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [sha(refreshToken)]);
  res.status(204).end();
});

authRouter.get('/me', authenticate, (req, res) => { res.json({ data: req.user }); });
