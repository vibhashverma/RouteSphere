import { pool, tx, type Db } from '../db/pool.js';

/** Postgres-backed job queue (SKIP LOCKED). Redis/BullMQ is the documented production alternative. */
export async function enqueue(db: Db, queue: string, payload: object, idempotencyKey?: string, delaySec = 0) {
  const r = await db.query(
    `INSERT INTO jobs(queue,payload,idempotency_key,run_at) VALUES ($1,$2,$3, now() + ($4 || ' seconds')::interval)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [queue, JSON.stringify(payload), idempotencyKey ?? null, String(delaySec)],
  );
  return r.rows[0]?.id as string | undefined;
}

export interface Job { id: string; queue: string; payload: any; attempts: number; max_attempts: number }

export async function claim(queue: string): Promise<Job | null> {
  return tx(async (c) => {
    const r = await c.query(
      `SELECT id FROM jobs WHERE queue=$1 AND status='queued' AND run_at <= now()
       ORDER BY run_at, id FOR UPDATE SKIP LOCKED LIMIT 1`, [queue]);
    if (!r.rowCount) return null;
    const u = await c.query(
      `UPDATE jobs SET status='running', locked_at=now(), attempts=attempts+1 WHERE id=$1
       RETURNING id,queue,payload,attempts,max_attempts`, [r.rows[0].id]);
    return u.rows[0];
  });
}

export async function complete(id: string) {
  await pool.query(`UPDATE jobs SET status='done', locked_at=NULL WHERE id=$1`, [id]);
}

/** Exponential backoff; after max_attempts the job is parked as 'dead' for manual recovery. */
export async function fail(job: Job, err: unknown) {
  const msg = String((err as Error)?.message ?? err).slice(0, 500);
  if (job.attempts >= job.max_attempts) {
    await pool.query(`UPDATE jobs SET status='dead', locked_at=NULL, last_error=$2 WHERE id=$1`, [job.id, msg]);
    return 'dead' as const;
  }
  const delay = Math.min(2 ** job.attempts * 5, 300);
  await pool.query(
    `UPDATE jobs SET status='queued', locked_at=NULL, last_error=$2, run_at=now() + ($3 || ' seconds')::interval WHERE id=$1`,
    [job.id, msg, String(delay)]);
  return 'retry' as const;
}

/** Recover jobs orphaned by a crashed worker. */
export async function recoverStuck(olderThanSec = 300) {
  const r = await pool.query(
    `UPDATE jobs SET status='queued', locked_at=NULL WHERE status='running' AND locked_at < now() - ($1 || ' seconds')::interval`,
    [String(olderThanSec)]);
  return r.rowCount ?? 0;
}

/** Controlled recovery path for dead/failed jobs. */
export async function retryDead(id: string) {
  const r = await pool.query(
    `UPDATE jobs SET status='queued', attempts=0, run_at=now(), last_error=NULL WHERE id=$1 AND status IN ('dead','failed') RETURNING id`, [id]);
  return (r.rowCount ?? 0) > 0;
}

export async function queueStats() {
  const r = await pool.query(`SELECT queue, status, count(*)::int AS n FROM jobs GROUP BY 1,2`);
  return r.rows as { queue: string; status: string; n: number }[];
}

/** Backlog health: queued-and-due jobs per queue and how long the oldest has been waiting (added after INCIDENT 4). */
export async function backlog() {
  const r = await pool.query(
    `SELECT queue, count(*)::int AS due, COALESCE(extract(epoch FROM now() - min(run_at)),0)::int AS oldest_age_sec
     FROM jobs WHERE status='queued' AND run_at <= now() GROUP BY queue`);
  return r.rows as { queue: string; due: number; oldest_age_sec: number }[];
}
