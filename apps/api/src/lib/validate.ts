import type { Request } from 'express';
import { z, ZodType } from 'zod';
import { HttpError } from './errors.js';

export function parse<T extends ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid input', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}
export const body = <T extends ZodType>(req: Request, s: T) => parse(s, req.body);
export const query = <T extends ZodType>(req: Request, s: T) => parse(s, req.query);

export const uuid = z.string().uuid();
export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const lat = z.number().min(-90).max(90);
export const lng = z.number().min(-180).max(180);
export const idParam = (req: Request, name = 'id') => parse(uuid, req.params[name]);
