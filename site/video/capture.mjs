/* eslint-disable no-console */
// Captures the real app screens used in the video.
// Run: node --env-file=.env site/video/capture.mjs   (app already running; BASE defaults to :3734)
// Needs SEED_* logins in .env and Microsoft Edge. Only invented demo cases are created.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, 'shots');
const BASE = process.env.BASE ?? 'http://localhost:3734';
const EDGE =
  process.env.EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9333;
const W = 1280;
const H = 760;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const edge = spawn(
  EDGE,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${join(tmpdir(), 'triago-video-edge')}`,
    '--no-first-run',
    '--hide-scrollbars',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  await sleep(200);
  try {
    wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json())
      .webSocketDebuggerUrl;
  } catch {
    /* not up yet */
  }
}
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
const send = (method, params = {}, sessionId) =>
  new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params, sessionId }));
  });

async function newSession(width = W, height = H) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  await s('Page.enable');
  await s('DOM.enable');
  await s('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await s('Emulation.setScrollbarsHidden', { hidden: true });
  await s('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const api = {
    raw: s,
    async go(path) {
      await s('Page.navigate', {
        url: path.startsWith('http') || path.startsWith('data') ? path : BASE + path,
      });
      await sleep(900);
    },
    async eval(expr) {
      const r = await s('Runtime.evaluate', {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
      return r.result.value;
    },
    async fill(sel, value) {
      await api.eval(
        `(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
    },
    async file(sel, path) {
      const { root } = await s('DOM.getDocument');
      const { nodeId } = await s('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
      await s('DOM.setFileInputFiles', { files: [path], nodeId });
      await api.eval(
        `document.querySelector(${JSON.stringify(sel)}).dispatchEvent(new Event('change',{bubbles:true}))`,
      );
    },
    async shot(name, full = false) {
      let clip;
      if (full) {
        const h = await api.eval('document.documentElement.scrollHeight');
        clip = { x: 0, y: 0, width: W, height: Math.min(h, 1400), scale: 1 };
      }
      const r = await s('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: full,
        ...(clip ? { clip } : {}),
      });
      writeFileSync(join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
      console.log('saved', name);
    },
    async login(email, password) {
      await api.go('/login');
      await api.fill('input[name="email"]', email);
      await api.fill('input[name="password"]', password);
      await api.shot('login');
      await api.eval('document.querySelector("form").submit()');
      await sleep(1200);
    },
  };
  return api;
}

// A made-up error dialog used as the demo "screenshot" the Level 1 person attaches.
const demoShot = join(OUT, 'demo-error.png');
{
  const p = await newSession(640, 260);
  const html =
    '<body style="margin:0;background:#dfe6ee;font:15px Segoe UI,system-ui,sans-serif"><div style="position:absolute;left:60px;top:30px;width:520px;background:#fff;border:1px solid #9aa7b4;box-shadow:0 6px 18px rgba(0,0,0,.18)"><div style="background:#1f4e79;color:#fff;padding:8px 12px">Microsoft Outlook</div><div style="padding:22px 20px;display:flex;gap:16px"><div style="width:40px;height:40px;border-radius:50%;background:#c0392b;color:#fff;font:bold 26px/40px sans-serif;text-align:center;flex:none">x</div><div><b>Outlook is not responding</b><p style="margin:8px 0 0;color:#333">The folder list on the left has gone and the window will not refresh. Windows is checking for a solution.</p></div></div><div style="padding:10px 20px 16px;text-align:right"><button style="padding:4px 28px">OK</button></div></div></body>';
  await p.go('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  const r = await p.raw('Page.captureScreenshot', { format: 'png' });
  writeFileSync(demoShot, Buffer.from(r.data, 'base64'));
}

const env = process.env;
const l1 = await newSession();
await l1.login(env.SEED_LEVEL1_EMAIL, env.SEED_LEVEL1_PASSWORD);

// Blocked: a thin case
await l1.go('/cases/new');
await l1.shot('form-empty');
await l1.fill('#problem', 'Outlook is broken');
await l1.eval('document.getElementById("case-form").requestSubmit()');
await sleep(1200);
await l1.shot('form-blocked');

const cases = [
  {
    problem:
      'The navigation pane (the folder list on the left) has disappeared in Outlook. Only the mail list and reading pane show. Three people on the team are affected.',
    recent:
      'A Windows and Office update installed overnight. Outlook worked the day before. Webmail still works fine.',
    tried:
      'Restarted the laptop twice, closed and reopened Outlook, tried safe mode (same error). Nothing helped.',
    shot: true,
  },
  {
    problem:
      'Shared finance drive (Z:) is not mapped after login. Other people on the team have it.',
    recent: 'Password was reset last Friday. Drive worked before that.',
    tried: 'Signed out and in again, rebooted, tried mapping it by hand and got "access denied".',
  },
  {
    problem: 'Outlook closes by itself when opening a calendar invite with an attachment.',
    recent: 'Began after the last Office update on Tuesday.',
    tried: 'Safe mode works. Repaired Office from Control Panel, no change.',
  },
  {
    problem: 'Label printer on level 3 prints blank pages from the warehouse app.',
    recent: 'Printer was moved to a new desk yesterday and got a new network cable.',
    tried: 'Power cycled it, reloaded labels, test page from the printer itself prints fine.',
  },
  {
    problem: 'New starter laptop cannot join the staff Wi-Fi, asks for a certificate.',
    recent: 'Laptop was imaged this morning, first login done.',
    tried: 'Forgot the network and retried, plugged into a cable (works), still no Wi-Fi.',
  },
];
const topics = [
  [
    'Badge reader at the side door rejects valid cards',
    'Reader firmware was updated on Monday.',
    'Tried two different cards and the manual override.',
  ],
  [
    'Meeting room display shows no signal',
    'Room 4 was rewired during the weekend.',
    'Swapped the HDMI cable and restarted the display.',
  ],
  [
    'Teams calls have no sound on a docking station',
    'Dock was replaced last week.',
    'Checked the default speaker and updated the audio driver.',
  ],
  [
    'Scanner sends blank PDFs to email',
    'Scanner moved to the new floor plan.',
    'Reset the scan profile and tried a different mailbox.',
  ],
  [
    'Password reset link expires immediately',
    'Mail filter rules were changed on Thursday.',
    'Requested three new links, all expired on click.',
  ],
  [
    'Laptop battery drains in under an hour',
    'Latest BIOS update installed last night.',
    'Ran the battery report and closed background apps.',
  ],
  [
    'Excel macro workbook is read only for the team',
    'File was moved to a new shared folder.',
    'Checked file attributes and re-saved a copy.',
  ],
];
for (const [problem, recent, tried] of topics)
  cases.push({ problem: problem + '. Several people on the floor are affected.', recent, tried });
let first = true;
for (const c of cases) {
  await l1.go('/cases/new');
  await l1.fill('#problem', c.problem);
  if (c.shot) await l1.file('#screenshot', demoShot);
  await l1.fill('#recent_events', c.recent);
  await l1.fill('#what_was_tried', c.tried);
  if (first) await l1.shot('form-filled');
  await l1.eval('document.getElementById("case-form").requestSubmit()');
  await sleep(1500);
  if (first) await l1.shot('form-saved');
  first = false;
}

// Level 2
const l2 = await newSession();
await l2.login(env.SEED_LEVEL2_EMAIL, env.SEED_LEVEL2_PASSWORD);
await l2.go('/cases');
await l2.shot('l2-list');
const ids = await l2.eval(
  `[...document.querySelectorAll('a[href^="/cases/"]')].map(a=>a.getAttribute('href')).filter(h=>/^\\/cases\\/[0-9a-f-]{36}$/.test(h))`,
);
console.log('cases', ids.length);
let vpn;
for (const href of ids) {
  await l2.go(href);
  const t = await l2.eval('document.body.innerText');
  if (/navigation pane/.test(t)) {
    vpn = href;
    break;
  }
}
await l2.shot('l2-detail');
await l2.shot('l2-detail-full', true);
// Ask for suggestions (Level 2 only): real retrieval, redaction and model call (or the rule-based
// fallback) in the local app, then rate them with the thumbs.
const waitFor = async (sel) => {
  for (let i = 0; i < 40; i++) {
    await sleep(1500);
    if (await l2.eval(`!!document.querySelector(${JSON.stringify(sel)})`)) return;
  }
};
await l2.eval('document.querySelector("form.suggestion-form button").click()');
await waitFor('.suggestion-steps, .suggestion-nomatch');
await sleep(600);
await l2.eval('document.querySelector(".suggestion-panel").scrollIntoView()');
await sleep(300);
await l2.shot('l2-suggest');
await l2.eval("document.querySelector('button[name=rating]').click()");
await sleep(2500);
await l2.eval('document.querySelector(".suggestion-panel").scrollIntoView()');
await sleep(300);
await l2.shot('l2-rated');
// Move some cases along so the dashboard has a spread
const picks = ids.filter((h) => h !== vpn);
for (const [i, href] of picks.slice(0, 8).entries()) {
  await l2.go(href);
  const sel = await l2.eval(`!!document.querySelector('select[name="status"]')`);
  if (!sel) continue;
  const status = i < 4 ? 'resolved' : 'in_progress';
  await l2.eval(`document.querySelector('select[name="status"]').value=${JSON.stringify(status)}`);
  if (status === 'resolved') {
    await l2.fill(
      'textarea[name="resolution"]',
      'Mapped the drive again with the new password and cleared the stored credential.',
    );
  }
  await l2.eval('document.querySelector("form.status-form").requestSubmit()');
  await sleep(1200);
}
await l2.go('/cases');
await l2.shot('l2-list-after');

// Spread the demo cases over the last 7 days so the dashboard has a shape (demo data only).
{
  const { default: pg } = await import('pg');
  const db = new pg.Client({ connectionString: env.DATABASE_URL });
  await db.connect();
  await db.query(
    `UPDATE cases c SET created_at = now() - make_interval(days => (r.n * 3) % 7, hours => (r.n * 5) % 9)
     FROM (SELECT id, row_number() OVER (ORDER BY id)::int AS n FROM cases) r WHERE r.id = c.id`,
  );
  await db.end();
}
const ad = await newSession();
await ad.login(env.SEED_ADMIN_EMAIL, env.SEED_ADMIN_PASSWORD);
await ad.go('/admin/dashboard');
await ad.shot('dashboard');
await ad.shot('dashboard-full', true);
await send('Browser.close').catch(() => {});
edge.kill();
process.exit(0);
