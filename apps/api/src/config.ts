import dotenv from 'dotenv';
import path from 'node:path';
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config();

const isTest = process.env.NODE_ENV === 'test' || !!process.env.VITEST;
export const config = {
  env: isTest ? 'test' : process.env.NODE_ENV ?? 'development',
  isTest,
  port: Number(process.env.API_PORT ?? 4000),
  databaseUrl: isTest
    ? process.env.TEST_DATABASE_URL ?? 'postgres://routesphere@localhost:5433/routesphere_test'
    : process.env.DATABASE_URL ?? 'postgres://routesphere@localhost:5433/routesphere',
  jwtSecret: process.env.JWT_ACCESS_SECRET ?? 'dev-only-secret-dev-only-secret-0000',
  accessTtlMin: Number(process.env.JWT_ACCESS_TTL_MIN ?? 15),
  refreshTtlDays: Number(process.env.JWT_REFRESH_TTL_DAYS ?? 7),
  bcryptCost: isTest ? 4 : 10,
  trackingUrl: process.env.TRACKING_URL ?? 'http://localhost:8001',
  routeUrl: process.env.ROUTE_URL ?? 'http://localhost:8002',
  routeTimeoutMs: Number(process.env.ROUTE_TIMEOUT_MS ?? 8000),
  internalKey: process.env.INTERNAL_SERVICE_KEY ?? 'dev-internal-key',
  webhookSecret: process.env.WEBHOOK_SECRET ?? 'dev-webhook-secret',
  uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR ?? '../../storage/uploads'),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
  mapsProvider: process.env.MAPS_PROVIDER ?? 'mock',
  notifyProvider: process.env.NOTIFY_PROVIDER ?? 'mock',
  labelProvider: process.env.LABEL_PROVIDER ?? 'mock',
};
