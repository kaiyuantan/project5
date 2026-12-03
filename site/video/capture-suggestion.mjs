/* eslint-disable no-console */
// Generates a REAL suggestion for the demo Outlook case with the app's own code (retrieval over
// the seed corpus, redaction, model call or rule-based fallback), renders the app's own panel
// markup with the app's own CSS, and saves site/video/shots/suggestion.png.
// Run (after capture.mjs created the demo cases):
//   npx tsx --env-file=.env site/video/capture-suggestion.mjs
// The model key is read from .env by the app code only. It is never printed.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { suggestForCase } from '../../src/modules/rag/generate.ts';
import { renderSuggestionPanel } from '../../src/modules/rag/views/suggestion-panel.ts';

const here = dirname(fileURLToPath(import.meta.url));
const css = (f) => readFileSync(join(here, '../../src/public/css', f), 'utf8');
const EDGE =
  process.env.EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const { rows } = await db.query(
  "SELECT id FROM cases WHERE problem LIKE '%navigation pane%' ORDER BY created_at DESC LIMIT 1",
);
await db.end();
const caseId = rows[0].id;
const s = await suggestForCase(caseId);
console.log(
  'model:',
  s.model ?? 'rules',
  '| no good match:',
  s.noGoodMatch,
  '| cited:',
  s.cited.length,
);

const panel = renderSuggestionPanel(s, { caseId, csrfToken: 'x' });
const html = `<!doctype html><meta charset="utf-8"><style>${css('base.css')}${css('components.css')}${css('suggestions.css')}
body{margin:0;padding:24px 32px;background:#f4f6f5}</style><main class="page">${panel}</main>`;
const file = join(tmpdir(), 'triago-suggestion.html');
writeFileSync(file, html);
const r = spawnSync(
  EDGE,
  [
    '--headless=new',
    '--hide-scrollbars',
    '--force-prefers-color-scheme=light',
    '--window-size=1000,500',
    `--screenshot=${join(here, 'shots', 'suggestion.png')}`,
    pathToFileURL(file).href,
  ],
  { stdio: 'ignore' },
);
console.log('edge exit', r.status);
process.exit(0);
