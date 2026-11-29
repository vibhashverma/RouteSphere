import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { forbidden, unauthorized } from './errors.js';

export type Role = 'dispatcher' | 'driver' | 'warehouse_operator' | 'customer' | 'fleet_admin';
export interface AuthUser { id: string; role: Role; email: string; name: string; warehouseId: string | null }

declare module 'express-serve-static-core' {
  interface Request { user?: AuthUser; requestId?: string }
}

export function signAccess(u: AuthUser) {
  return jwt.sign({ sub: u.id, role: u.role, email: u.email, name: u.name, wh: u.warehouseId }, config.jwtSecret, {
    expiresIn: `${config.accessTtlMin}m`, algorithm: 'HS256',
  });
}

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) throw unauthorized();
  try {
    const p = jwt.verify(h.slice(7), config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    req.user = { id: p.sub!, role: p.role, email: p.email, name: p.name, warehouseId: p.wh ?? null };
    next();
  } catch {
    throw unauthorized('Invalid or expired token');
  }
}

/** RBAC gate. Resource-level checks live in access.ts. */
export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) throw unauthorized();
  if (!roles.includes(req.user.role)) throw forbidden();
  next();
};
