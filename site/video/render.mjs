/* eslint-disable no-console */
// Renders the Triago promo video with Microsoft Edge (headless) and Node only; no ffmpeg needed.
//
//   node site/video/render.mjs poster                 -> site/media/poster.png
//   node site/video/render.mjs frames 3 12 30 55 70   -> site/video/frames/f_<t>.png (exact frames)
//   node site/video/render.mjs record                 -> site/media/triago-demo.webm (real time, ~85 s)
//
// How it works: a tiny local server serves site/video and accepts the finished recording on
// POST /save. Edge loads index.html (?t=.. for a frame, ?record=1 to record the canvas with
// MediaRecorder). Set EDGE to another browser path if Edge is not in the default place.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const mediaDir = join(here, '..', 'media');
const EDGE =
  process.env.EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const [mode = 'poster', ...args] = process.argv.slice(2);
const DEBUG_PORT = 9334;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

mkdirSync(mediaDir, { recursive: true });
let saved;
const savedPromise = new Promise((r) => (saved = r));
const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/save') {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      const out = join(mediaDir, 'triago-demo.webm');
      writeFileSync(out, Buffer.concat(parts));
      res.end('ok');
      saved(out);
    });
    return;
  }
  const rel = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(
    /^[\\/]+/,
    '',
  );
  const file = join(here, rel || 'index.html');
  if (!file.startsWith(here) || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404;
    return res.end('not found');
  }
  res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const edge = spawn(
  EDGE,
  [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${join(tmpdir(), 'triago-video-render')}`,
    '--no-first-run',
    '--hide-scrollbars',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
let wsUrl;
for (let i = 0; i < 60 && !wsUrl; i++) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
    wsUrl = list.find((x) => x.type === 'page')?.webSocketDebuggerUrl;
  } catch {
    /* not up yet */
  }
}
if (!wsUrl) throw new Error('Could not start Edge at ' + EDGE);
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) {
    const { res, rej } = pending.get(d.id);
    pending.delete(d.id);
    if (d.error) rej(new Error(d.error.message));
    else res(d.result);
  }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 1280,
  height: 720,
  deviceScaleFactor: 1,
  mobile: false,
});
await send('Emulation.setEmulatedMedia', {
  features: [{ name: 'prefers-color-scheme', value: 'light' }],
});

async function frame(t, outFile) {
  await send('Page.navigate', { url: `${base}/index.html?t=${t}` });
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    const r = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
    if (r.result.value === 'ready') break;
  }
  await sleep(150);
  // grab the canvas pixels exactly (1280 x 720), not a screenshot of the page
  const r = await send('Runtime.evaluate', {
    expression: "document.getElementById('stage').toDataURL('image/png')",
    returnByValue: true,
  });
  writeFileSync(outFile, Buffer.from(r.result.value.split(',')[1], 'base64'));
  console.log('wrote', outFile);
}

try {
  if (mode === 'poster') {
    await frame(Number(args[0] ?? 4.6), join(mediaDir, 'poster.png'));
  } else if (mode === 'frames') {
    const dir = join(here, 'frames');
    mkdirSync(dir, { recursive: true });
    for (const t of args) await frame(Number(t), join(dir, `f_${String(t).padStart(5, '0')}.png`));
  } else if (mode === 'record') {
    await send('Page.navigate', { url: `${base}/index.html?record=1` });
    const out = await Promise.race([
      savedPromise,
      sleep(150000).then(() => {
        throw new Error('Recording did not finish');
      }),
    ]);
    console.log('wrote', out);
  } else {
    throw new Error('Unknown mode ' + mode + ' (poster | frames | record)');
  }
} finally {
  await send('Browser.close').catch(() => {});
  edge.kill();
  server.close();
}
process.exit(0);
