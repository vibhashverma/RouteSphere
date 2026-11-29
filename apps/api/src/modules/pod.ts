import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, tx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { isAssignedDriver, visibleShipment } from '../lib/access.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { transitionShipment } from '../lib/shipmentService.js';
import { body, idParam, lat, lng } from '../lib/validate.js';

export const podRouter = Router();
podRouter.use(authenticate);

const MAX_BYTES = 2 * 1024 * 1024;
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
};
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg' };

const schema = z.object({
  recipientName: z.string().trim().min(1).max(120),
  notes: z.string().max(500).optional(),
  lat: lat.optional(), lng: lng.optional(),
  photoBase64: z.string().max(Math.ceil(MAX_BYTES * 1.4)).optional(),
  photoMime: z.enum(['image/png', 'image/jpeg']).optional(),
});

/** Complete a delivery: stores proof AND moves the shipment to 'delivered' in ONE transaction. */
podRouter.post('/:id/pod', express.json({ limit: '4mb' }), requireRole('driver'), async (req, res) => {
  const id = idParam(req);
  const b = body(req, schema);
  const user = req.user!;
  if (b.photoBase64 && !b.photoMime) throw unprocessable('photoMime is required with photoBase64', 'PHOTO_MIME_REQUIRED');

  let fileKey: string | null = null; let sha: string | null = null; let size: number | null = null;
  if (b.photoBase64) {
    const buf = Buffer.from(b.photoBase64, 'base64');
    if (buf.length === 0 || buf.length > MAX_BYTES) throw unprocessable('Photo must be between 1 byte and 2 MB', 'PHOTO_SIZE');
    if (!MAGIC[b.photoMime!](buf)) throw unprocessable('File content does not match the declared image type', 'PHOTO_TYPE_MISMATCH');
    fileKey = `${randomUUID()}.${EXT[b.photoMime!]}`; // server-generated name: no path traversal
    sha = createHash('sha256').update(buf).digest('hex'); size = buf.length;
    fs.mkdirSync(config.uploadDir, { recursive: true });
    fs.writeFileSync(path.join(config.uploadDir, fileKey), buf);
  }
  try {
    const out = await tx(async (c) => {
      const s = await visibleShipment(c, user, id, true);
      // non-cancelled (not only 'active'): a retry after a successful delivery must replay, not 403
      if (!(await isAssignedDriver(c, user.id, id, false))) throw forbidden('You are not assigned to this shipment');
      const ex = (await c.query('SELECT * FROM proof_of_delivery WHERE shipment_id=$1', [id])).rows[0];
      if (ex) return { pod: ex, replayed: true, shipment: s };
      const pod = (await c.query(
        `INSERT INTO proof_of_delivery(shipment_id,recipient_name,notes,lat,lng,file_key,file_mime,file_sha256,file_size,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [id, b.recipientName, b.notes ?? null, b.lat ?? null, b.lng ?? null, fileKey, b.photoMime ?? null, sha, size, user.id])).rows[0];
      const t = await transitionShipment(c, { shipmentId: id, to: 'delivered', actor: { id: user.id, role: 'driver' }, reason: 'Proof of delivery recorded', eventRef: `pod:${id}`, requestId: req.requestId });
      await c.query(`UPDATE shipment_stops SET status='completed' WHERE shipment_id=$1 AND kind='delivery'`, [id]);
      await audit(c, user.id, 'pod.create', 'shipment', id, { hasPhoto: !!fileKey }, req.requestId);
      return { pod, replayed: false, shipment: t.shipment };
    });
    if (out.replayed && fileKey) fs.rmSync(path.join(config.uploadDir, fileKey), { force: true }); // unused upload
    res.status(out.replayed ? 200 : 201).json({ data: podDto(out.pod), meta: { replayed: out.replayed } });
  } catch (e) {
    if (fileKey) fs.rmSync(path.join(config.uploadDir, fileKey), { force: true }); // no orphan files on failure
    throw e;
  }
});

const podDto = (p: any) => ({ id: p.id, shipmentId: p.shipment_id, recipientName: p.recipient_name, notes: p.notes, lat: p.lat, lng: p.lng, deliveredAt: p.delivered_at, hasPhoto: !!p.file_key, photoMime: p.file_mime, photoSha256: p.file_sha256 });

async function loadPod(req: express.Request) {
  const s = await visibleShipment(pool, req.user!, idParam(req));
  const p = (await pool.query('SELECT * FROM proof_of_delivery WHERE shipment_id=$1', [s.id])).rows[0];
  if (!p) throw notFound('No proof of delivery for this shipment');
  if (req.user!.role === 'warehouse_operator') throw notFound('Shipment not found'); // not in their remit
  return p;
}

podRouter.get('/:id/pod', async (req, res) => { res.json({ data: podDto(await loadPod(req)) }); });

/** Files are never served from a public path; every read passes authorization. */
podRouter.get('/:id/pod/photo', async (req, res) => {
  const p = await loadPod(req);
  if (!p.file_key) throw notFound('No photo attached');
  const f = path.join(config.uploadDir, path.basename(p.file_key));
  if (!fs.existsSync(f)) throw conflict('Stored file is missing', 'FILE_MISSING');
  res.setHeader('content-type', p.file_mime);
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  fs.createReadStream(f).pipe(res);
});
