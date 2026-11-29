import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { pool } from '../db/pool.js';
import { conflict } from './errors.js';

/**
 * Idempotency-Key support for POST creation endpoints.
 * Same key + same body  -> replay the stored response.
 * Same key + different body -> 422-style conflict.
 * Returns true if a response was replayed (caller must stop).
 */
export async function replayIfSeen(req: Request, res: Response): Promise<{ replayed: boolean; key?: string; hash?: string }> {
  const key = req.header('idempotency-key');
  if (!key || !req.user) return { replayed: false };
  if (key.length > 128) throw conflict('Idempotency-Key too long', 'BAD_IDEMPOTENCY_KEY');
  const hash = createHash('sha256').update(JSON.stringify(req.body ?? {})).digest('hex');
  const ins = await pool.query(
    `INSERT INTO idempotency_keys(key,user_id,request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING key`,
    [key, req.user.id, hash]);
  if (ins.rowCount) return { replayed: false, key, hash };
  const ex = (await pool.query(`SELECT request_hash,status_code,response FROM idempotency_keys WHERE key=$1 AND user_id=$2`, [key, req.user.id])).rows[0];
  if (ex.request_hash !== hash) throw conflict('Idempotency-Key reused with a different request body', 'IDEMPOTENCY_MISMATCH');
  if (ex.status_code == null) throw conflict('A request with this Idempotency-Key is still in progress', 'IDEMPOTENCY_IN_PROGRESS');
  res.setHeader('Idempotent-Replay', 'true');
  res.status(ex.status_code).json(ex.response);
  return { replayed: true };
}

export async function storeResponse(req: Request, key: string | undefined, status: number, response: object) {
  if (!key || !req.user) return;
  await pool.query(`UPDATE idempotency_keys SET status_code=$3, response=$4 WHERE key=$1 AND user_id=$2`, [key, req.user.id, status, JSON.stringify(response)]);
}

export async function releaseKey(req: Request, key: string | undefined) {
  if (key && req.user) await pool.query(`DELETE FROM idempotency_keys WHERE key=$1 AND user_id=$2 AND status_code IS NULL`, [key, req.user.id]);
}
