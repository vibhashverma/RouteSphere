// Renders docs/architecture/*.svg to PNG (for the PDF report) using Playwright's Chromium.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('docs/architecture');
const browser = await chromium.launch();
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.svg'))) {
  const svg = fs.readFileSync(path.join(dir, f), 'utf8');
  const [, w, h] = /width='(\d+)' height='(\d+)'/.exec(svg);
  const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1.5 });
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({ path: path.join(dir, f.replace('.svg', '.png')) });
  await page.close();
  console.log('rendered', f, `${w}x${h}`);
}
await browser.close();
