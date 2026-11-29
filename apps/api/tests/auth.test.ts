import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../src/db/seed.js';
import { http, resetLoginLimiter, USERS } from './helpers.js';

beforeEach(() => resetLoginLimiter());
const login = (email = USERS.dispatcher, password = DEMO_PASSWORD) => http().post('/api/v1/auth/login').send({ email, password });

describe('authentication', () => {
  it('logs in and returns tokens without password hash', async () => {
    const r = await login();
    expect(r.status).toBe(200);
    expect(r.body.data.accessToken).toBeTruthy();
    expect(JSON.stringify(r.body)).not.toMatch(/password/i);
  });
  it('rejects wrong password and unknown user with the same generic error', async () => {
    const a = await login(USERS.dispatcher, 'wrong-password');
    const b = await login('nobody@routesphere.test');
    expect(a.status).toBe(401); expect(b.status).toBe(401);
    expect(a.body.error.message).toBe(b.body.error.message);
  });
  it('validates input (400 with field details)', async () => {
    const r = await http().post('/api/v1/auth/login').send({ email: 'not-an-email' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
    expect(r.body.error.details.length).toBeGreaterThan(0);
  });
  it('rate-limits repeated failures', async () => {
    for (let i = 0; i < 8; i++) await login(USERS.customer2, 'bad-password');
    expect((await login(USERS.customer2, 'bad-password')).status).toBe(429);
    expect((await login(USERS.customer2)).status).toBe(429); // even the right password is blocked during lockout
  });
  it('rotates refresh tokens and detects reuse (revokes the family)', async () => {
    const l = (await login()).body.data;
    const r1 = await http().post('/api/v1/auth/refresh').send({ refreshToken: l.refreshToken });
    expect(r1.status).toBe(200);
    const replay = await http().post('/api/v1/auth/refresh').send({ refreshToken: l.refreshToken });
    expect(replay.status).toBe(401);
    // the new token from the first refresh is now revoked too
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.data.refreshToken })).status).toBe(401);
  });
  it('logout revokes the refresh token', async () => {
    const l = (await login()).body.data;
    expect((await http().post('/api/v1/auth/logout').send({ refreshToken: l.refreshToken })).status).toBe(204);
    expect((await http().post('/api/v1/auth/refresh').send({ refreshToken: l.refreshToken })).status).toBe(401);
  });
  it('requires a valid bearer token', async () => {
    expect((await http().get('/api/v1/shipments')).status).toBe(401);
    expect((await http().get('/api/v1/shipments').set('Authorization', 'Bearer garbage')).status).toBe(401);
  });
  it('returns request ids and a consistent error envelope', async () => {
    const r = await http().get('/api/v1/shipments').set('x-request-id', 'rid-123');
    expect(r.headers['x-request-id']).toBe('rid-123');
    expect(r.body.error).toMatchObject({ code: 'UNAUTHORIZED', requestId: 'rid-123' });
  });
  it('never leaks stack traces on malformed JSON or unknown routes', async () => {
    const bad = await http().post('/api/v1/auth/login').set('content-type', 'application/json').send('{oops');
    expect(bad.status).toBe(400);
    const nf = await http().get('/api/v1/nope');
    expect(nf.status).toBe(404);
    expect(JSON.stringify(nf.body)).not.toMatch(/at .*\.ts/);
  });
});

describe('health', () => {
  it('liveness, readiness and metrics', async () => {
    expect((await http().get('/health')).body.status).toBe('ok');
    expect((await http().get('/ready')).body.db).toBe('up');
    expect((await http().get('/metrics')).text).toContain('routesphere_http_requests_total');
  });
});
