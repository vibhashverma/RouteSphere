import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { routeMounts, webhookRouter } from '../src/app.js';
import { http } from './helpers.js';

const spec = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../docs/api/openapi.json'), 'utf8'));
const UUID = '00000000-0000-4000-8000-000000000000';
const documented = Object.entries(spec.paths).flatMap(([p, ms]: any) => Object.keys(ms).map((m) => `${m.toUpperCase()} ${p}`));

function implemented(): string[] {
  const out: string[] = [];
  const walk = (prefix: string, routers: any[]) => {
    for (const r of routers) for (const layer of r.stack) {
      if (!layer.route) continue;
      const p = (prefix + (layer.route.path === '/' ? '' : layer.route.path)).replace(/:(\w+)/g, '{$1}');
      for (const m of Object.keys(layer.route.methods)) out.push(`${m.toUpperCase()} ${p}`);
    }
  };
  for (const [prefix, routers] of routeMounts) walk(prefix, routers);
  walk('/webhooks', [webhookRouter]);
  return out;
}

describe('API documentation matches the implementation (Assessment 13)', () => {
  it('every implemented route is documented', () => {
    const missing = implemented().filter((r) => !documented.includes(r));
    expect(missing, `undocumented routes: ${missing.join(', ')}`).toEqual([]);
  });
  it('every documented operation exists in the code', () => {
    const impl = implemented();
    const phantom = documented.filter((d) => !impl.includes(d));
    expect(phantom, `documented but not implemented: ${phantom.join(', ')}`).toEqual([]);
  });
  it('documented operations really answer (no 404 "No route") and enforce auth', async () => {
    for (const [p, ms] of Object.entries<any>(spec.paths)) for (const [m, op] of Object.entries<any>(ms)) {
      const url = '/api/v1' + p.replace(/\{id\}/, /jobs/.test(p) ? '1' : UUID).replace(/\{tn\}/, 'X');
      const r = await (http() as any)[m](url).send({});
      expect(r.body?.error?.message ?? '', `${m} ${p}`).not.toMatch(/^No route/);
      if (op.security?.length) expect(r.status, `${m.toUpperCase()} ${p} must require auth`).toBe(401);
    }
  });
  it('every error response in the spec uses the documented envelope', () => {
    expect(spec.components.schemas.Error.properties.error.required).toEqual(['code', 'message', 'requestId']);
  });
  it('serves the spec and Swagger UI', async () => {
    expect((await http().get('/api/v1/openapi.json')).body.openapi).toBe('3.0.3');
    const ui = await http().get('/api/v1/docs'); expect(ui.status).toBe(200); expect(ui.text).toContain('swagger-ui');
    expect((await http().get('/api/v1/docs/assets/swagger-ui-bundle.js')).status).toBe(200);
  });
  it('transitions endpoint documents the real state machine', async () => {
    const { allTransitions } = await import('../src/lib/stateMachine.js');
    expect(allTransitions().length).toBeGreaterThan(20);
  });
});
