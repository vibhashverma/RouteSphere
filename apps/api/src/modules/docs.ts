import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express, { Router } from 'express';

const require = createRequire(import.meta.url);
const specPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/api/openapi.json');

/** Self-hosted Swagger UI (no CDN) at /api/v1/docs, spec at /api/v1/openapi.json. Regenerate the spec with `node scripts/gen-api-docs.mjs`. */
export const docsRouter = Router();
docsRouter.get('/openapi.json', (_req, res) => {
  if (!fs.existsSync(specPath)) return void res.status(404).json({ error: { code: 'NOT_FOUND', message: 'OpenAPI spec not generated' } });
  res.type('application/json').send(fs.readFileSync(specPath, 'utf8'));
});
docsRouter.get('/docs', (_req, res) => {
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>RouteSphere API docs</title>
<link rel="stylesheet" href="/api/v1/docs/assets/swagger-ui.css"></head><body><div id="swagger-ui"></div>
<script src="/api/v1/docs/assets/swagger-ui-bundle.js"></script><script src="/api/v1/docs/init.js"></script></body></html>`);
});
docsRouter.get('/docs/init.js', (_req, res) => {
  res.type('application/javascript').send(`window.ui = SwaggerUIBundle({ url: '/api/v1/openapi.json', dom_id: '#swagger-ui', deepLinking: true, persistAuthorization: true });`);
});
docsRouter.use('/docs/assets', express.static(require('swagger-ui-dist').getAbsoluteFSPath()));
