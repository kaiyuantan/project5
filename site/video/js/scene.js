/* global Image */
// Triago promo video: every frame is a pure function of time, drawn on a 1280x720 canvas.
//   TriagoVideo.render(ctx, t)   draws the frame at t seconds (0 .. DURATION)
// No randomness, no Date.now(): the same t always gives the same pixels, so frames can be
// rendered, seeked and re-recorded exactly. Colours are the brand tokens in src/public/css/base.css.
(function (root) {
  'use strict';

  const W = 1280;
  const H = 720;
  const C = {
    bg: '#f4f6f5',
    card: '#ffffff',
    sunken: '#e8edeb',
    fg: '#14201f',
    muted: '#475756',
    line: '#d3dad7',
    lineStrong: '#6f7f7d',
    teal: '#0b6b6f',
    tealDark: '#08585b',
    amber: '#f5b72e',
    signal: '#d98e04',
    warn: '#7a4700',
    warnBg: '#fdf0d5',
    ok: '#14603a',
    okBg: '#ddf2e6',
    err: '#a3261e',
    errBg: '#fcebe9',
  };
  const SANS = '"Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';
  const MONO = 'Consolas, "SFMono-Regular", Menlo, monospace';

  // Scene start times (seconds) and the total length.
  const SCENES = [
    { id: 'title', start: 0, dur: 6 },
    { id: 'problem', start: 6, dur: 16 },
    { id: 'intake', start: 22, dur: 16 },
    { id: 'triage', start: 38, dur: 14 },
    { id: 'suggest', start: 52, dur: 12 },
    { id: 'dashboard', start: 64, dur: 12 },
    { id: 'close', start: 76, dur: 8 },
  ];
  const DURATION = 84;

  // Burned-in captions (same lines as SCRIPT.md). [start, end, text]
  const CAPTIONS = [
    [0.8, 5.6, 'Triago: log it once, triage it fast.'],
    [6.6, 11.5, 'A case reaches Level 2 with no context and no record of what was tried.'],
    [11.8, 17.5, 'So the team writes back, waits, and asks again. Some cases take up to a week.'],
    [17.8, 21.8, 'And none of it is logged, so there is nothing to count.'],
    [22.6, 28.5, 'With Triago, Level 1 logs a case with four details.'],
    [28.8, 32.8, 'Too thin? The case is blocked: "Please provide more information."'],
    [33.2, 37.6, 'Once all four are in, the case goes through.'],
    [38.6, 44.0, 'Level 2 sees every logged case, filtered by status.'],
    [44.4, 51.6, 'Each case shows all four details, so Level 2 does not call the user back.'],
    [52.6, 58.0, 'Coming next: suggestions from similar resolved cases, with citations (concept).'],
    [58.4, 63.6, 'Level 2 will rate each suggestion, and Level 1 never sees them.'],
    [64.6, 70.0, 'Every case is logged, so the dashboard can count them by status and by day.'],
    [70.4, 75.6, 'Counts only, no case text: evidence of the manpower needed. Demo data.'],
    [76.6, 83.4, 'Triago. Log it once. Triage it fast.'],
  ];

  // ---------- helpers ----------
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const prog = (t, a, b) => clamp((t - a) / (b - a));
  const easeOut = (p) => 1 - Math.pow(1 - p, 3);
  const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
  const lerp = (a, b, p) => a + (b - a) * p;

  function rr(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }
  function fillRR(ctx, x, y, w, h, r, fill, stroke, lw = 1) {
    rr(ctx, x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.stroke();
    }
  }
  function text(ctx, s, x, y, o = {}) {
    ctx.font = `${o.weight || 400} ${o.size || 18}px ${o.font || SANS}`;
    ctx.fillStyle = o.color || C.fg;
    ctx.textAlign = o.align || 'left';
    ctx.textBaseline = o.base || 'alphabetic';
    ctx.letterSpacing = o.track || '0px';
    ctx.fillText(s, x, y);
    ctx.letterSpacing = '0px';
  }
  function wrap(ctx, s, maxW, size, weight = 400, font = SANS) {
    ctx.font = `${weight} ${size}px ${font}`;
    const words = s.split(' ');
    const lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? cur + ' ' + w : w;
      if (ctx.measureText(test).width > maxW && cur) {
        lines.push(cur);
        cur = w;
      } else cur = test;
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function para(ctx, s, x, y, maxW, o = {}) {
    const size = o.size || 18;
    const lh = o.lh || Math.round(size * 1.45);
    const lines = wrap(ctx, s, maxW, size, o.weight || 400, o.font || SANS);
    lines.forEach((l, i) => text(ctx, l, x, y + i * lh, o));
    return y + lines.length * lh;
  }
  function withAlpha(ctx, a, fn) {
    ctx.save();
    ctx.globalAlpha *= clamp(a);
    fn();
    ctx.restore();
  }
  // Fade/slide in element: returns alpha and y offset.
  const appear = (t, at, dur = 0.5) => easeOut(prog(t, at, at + dur));

  // ---------- images ----------
  const IMG = {};
  const IMG_FILES = {
    wordmark: 'assets/wordmark.svg',
    formEmpty: 'shots/form-empty.png',
    formBlocked: 'shots/form-blocked.png',
    formFilled: 'shots/form-filled.png',
    formSaved: 'shots/form-saved.png',
    l2List: 'shots/l2-list-after.png',
    l2Detail: 'shots/l2-detail-full.png',
    dashboard: 'shots/dashboard-full.png',
  };
  function load() {
    return Promise.all(
      Object.entries(IMG_FILES).map(
        ([k, src]) =>
          new Promise((res, rej) => {
            const im = new Image();
            im.onload = () => {
              IMG[k] = im;
              res();
            };
            im.onerror = () => rej(new Error('could not load ' + src));
            im.src = src;
          }),
      ),
    );
  }

  // ---------- brand mark (animated) ----------
  // Geometry from src/public/brand/mark.svg, 32 x 32 units.
  function mark(ctx, x, y, size, t0) {
    // t0: seconds since the mark starts building; pass 99 for the finished mark
    const s = size / 32;
    const tile = easeOut(prog(t0, 0, 0.5));
    ctx.save();
    ctx.translate(x + size / 2, y + size / 2);
    ctx.scale(0.6 + 0.4 * tile, 0.6 + 0.4 * tile);
    ctx.translate(-size / 2, -size / 2);
    ctx.globalAlpha *= tile;
    fillRR(ctx, 0, 0, size, size, 7 * s, C.teal);
    const chips = [
      [5, '#ffffff', 0.45],
      [13, '#ffffff', 0.75],
      [21, C.amber, 1.05],
    ];
    for (const [cx, col, at] of chips) {
      const p = easeOut(prog(t0, at, at + 0.45));
      const off = (1 - p) * -30 * s;
      ctx.globalAlpha = tile * p;
      fillRR(ctx, (cx - 0) * s + off, 7 * s, 6 * s, 4 * s, 1.5 * s, col);
    }
    const sp = easeInOut(prog(t0, 1.5, 2.0));
    ctx.globalAlpha = tile;
    fillRR(ctx, 14 * s, 14 * s, 4 * s, Math.max(0.01, 12 * s * sp), 1.5 * s, '#ffffff');
    ctx.restore();
  }

  // ---------- chrome shared by scenes ----------
  function sceneLabel(ctx, label, t) {
    const a = appear(t, 0.2, 0.4);
    withAlpha(ctx, a, () => {
      mark(ctx, 40, 26, 26, 99);
      text(ctx, label, 78, 46, { size: 17, weight: 600, color: C.muted });
    });
  }

  function browser(ctx, x, y, w, vh, o) {
    // o: { url, draw(ctx, scale) } draws the screenshot content clipped to the viewport
    const bar = 30;
    fillRR(ctx, x, y, w, vh + bar, 8, C.card, C.lineStrong, 1.5);
    ctx.save();
    rr(ctx, x, y, w, vh + bar, 8);
    ctx.clip();
    ctx.fillStyle = C.sunken;
    ctx.fillRect(x, y, w, bar);
    fillRR(ctx, x + 12, y + 6, Math.min(w - 24, 320), 18, 9, C.card, C.line);
    text(ctx, o.url, x + 24, y + 19.5, { size: 12.5, color: C.muted, font: MONO });
    ctx.fillStyle = C.line;
    ctx.fillRect(x, y + bar - 1, w, 1);
    ctx.beginPath();
    ctx.rect(x, y + bar, w, vh);
    ctx.clip();
    o.draw(ctx, x, y + bar);
    ctx.restore();
  }
  function shot(ctx, img, x, y, scale, pan = 0, alpha = 1) {
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.drawImage(img, x, y - pan, img.width * scale, img.height * scale);
    ctx.restore();
  }
  function ring(ctx, x, y, w, h, a, pulseT) {
    if (a <= 0) return;
    withAlpha(ctx, a, () => {
      const g = 4 + (pulseT === undefined ? 0 : Math.sin(pulseT * 5) * 1);
      fillRR(ctx, x - g, y - g, w + g * 2, h + g * 2, 6, null, C.teal, 3);
    });
  }
  function tick(ctx, x, y, r, col) {
    ctx.strokeStyle = col;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x - r * 0.45, y + r * 0.02);
    ctx.lineTo(x - r * 0.1, y + r * 0.4);
    ctx.lineTo(x + r * 0.5, y - r * 0.35);
    ctx.stroke();
  }
  function chip(ctx, label, x, y, o = {}) {
    ctx.font = `600 ${o.size || 15}px ${SANS}`;
    const w = ctx.measureText(label).width + 22;
    const h = (o.size || 15) + 14;
    fillRR(ctx, x, y, w, h, h / 2, o.bg || C.warnBg, o.border || C.signal, 1.5);
    text(ctx, label, x + 11, y + h / 2 + (o.size || 15) * 0.35, {
      size: o.size || 15,
      weight: 600,
      color: o.color || C.warn,
    });
    return w;
  }

  // ---------- scenes ----------
  function sTitle(ctx, t) {
    // mark builds 0.2 .. 2.2, then slides left as the wordmark appears
    const slide = easeInOut(prog(t, 2.2, 3.0));
    const size = 150;
    const lockW = size + 36 + 90 * 2.2; // wordmark drawn at 2.2x (198px wide)
    const startX = W / 2 - size / 2;
    const endX = W / 2 - lockW / 2;
    const mx = lerp(startX, endX, slide);
    const my = 215;
    mark(ctx, mx, my, size, t - 0.2);
    withAlpha(ctx, slide, () => {
      const wm = IMG.wordmark;
      const wh = 34 * 2.2;
      ctx.drawImage(
        wm,
        mx + size + 36 + (1 - slide) * -30,
        my + size / 2 - wh / 2 + 2,
        90 * 2.2,
        wh,
      );
    });
    withAlpha(ctx, appear(t, 3.2, 0.6), () => {
      text(ctx, 'Log it once. Triage it fast.', W / 2, 455, {
        size: 34,
        weight: 700,
        align: 'center',
        track: '-0.5px',
      });
    });
    withAlpha(ctx, appear(t, 3.9, 0.6), () => {
      text(ctx, 'Case intake for the Level 2 technical team', W / 2, 497, {
        size: 20,
        color: C.muted,
        align: 'center',
      });
    });
  }

  const EMAILS = [
    { who: 'Level 2', day: 1, at: 1.6, body: 'Which error do you see?', up: true },
    { who: 'Affected user', day: 2, at: 3.3, body: 'A pop-up, not sure what it said.', up: false },
    { who: 'Level 2', day: 3, at: 5.0, body: 'Is it only at home? Any recent update?', up: true },
    {
      who: 'Affected user',
      day: 5,
      at: 6.7,
      body: 'I think there was an update on Monday.',
      up: false,
    },
    { who: 'Level 2', day: 5, at: 8.4, body: 'What have you tried so far?', up: true },
    { who: 'Affected user', day: 7, at: 10.1, body: 'Restarted it twice.', up: false },
  ];
  function sProblem(ctx, t) {
    sceneLabel(ctx, 'Today', t);
    withAlpha(ctx, appear(t, 0.2, 0.5), () => {
      text(ctx, 'A case arrives with no context', 60, 112, {
        size: 40,
        weight: 700,
        track: '-0.8px',
      });
      text(ctx, 'Level 2 has to ask the user for everything, one email at a time.', 60, 150, {
        size: 20,
        color: C.muted,
      });
    });
    const x0 = 110;
    const x1 = 1170;
    const ay = 335;
    const dx = (d) => x0 + ((d - 1) * (x1 - x0)) / 6;
    // axis
    ctx.strokeStyle = C.lineStrong;
    ctx.lineWidth = 2;
    withAlpha(ctx, appear(t, 0.6, 0.6), () => {
      ctx.beginPath();
      ctx.moveTo(x0 - 30, ay);
      ctx.lineTo(x1 + 30, ay);
      ctx.stroke();
      for (let d = 1; d <= 7; d++) {
        ctx.beginPath();
        ctx.moveTo(dx(d), ay - 6);
        ctx.lineTo(dx(d), ay + 6);
        ctx.stroke();
        text(ctx, 'Day ' + d, dx(d), ay + 28, { size: 15, color: C.muted, align: 'center' });
      }
    });
    // playhead
    const ph = prog(t, 1.2, 11.2);
    const phx = lerp(dx(1), dx(7), ph);
    ctx.strokeStyle = C.teal;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x0 - 30, ay);
    ctx.lineTo(phx, ay);
    ctx.stroke();
    // emails
    let count = 0;
    for (const e of EMAILS) {
      const a = appear(t, e.at, 0.45);
      if (a <= 0) continue;
      count++;
      const cw = 250;
      const ch = 78;
      const cx = clamp(dx(e.day) - cw / 2, 50, W - 50 - cw);
      const cy = e.up ? 188 - (1 - a) * 14 : 405 + (1 - a) * 14;
      withAlpha(ctx, a, () => {
        const col = e.up ? C.teal : C.lineStrong;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(dx(e.day), e.up ? cy + ch : cy);
        ctx.lineTo(dx(e.day), ay + (e.up ? -6 : 34));
        ctx.stroke();
        fillRR(ctx, cx, cy, cw, ch, 8, C.card, col, 2);
        text(ctx, e.who, cx + 14, cy + 25, {
          size: 14,
          weight: 700,
          color: e.up ? C.teal : C.muted,
        });
        para(ctx, e.body, cx + 14, cy + 50, cw - 28, { size: 16.5, lh: 20 });
        ctx.fillStyle = e.up ? C.teal : C.lineStrong;
        ctx.beginPath();
        ctx.arc(dx(e.day), ay, 6, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    // counter
    withAlpha(ctx, appear(t, 1.4, 0.4), () => {
      text(ctx, String(count), 1160, 128, { size: 54, weight: 700, align: 'right', color: C.teal });
      text(ctx, count === 1 ? 'email' : 'emails', 1160, 154, {
        size: 18,
        color: C.muted,
        align: 'right',
      });
    });
    // flag
    const fa = appear(t, 11.5, 0.5);
    withAlpha(ctx, fa, () => {
      const fx = dx(7);
      ctx.fillStyle = C.signal;
      ctx.beginPath();
      ctx.arc(fx, ay, 11, 0, Math.PI * 2);
      ctx.fill();
      fillRR(ctx, fx - 215, 505, 230, 40, 8, C.warnBg, C.signal, 1.5);
      text(ctx, 'Work can finally start', fx - 200, 531, { size: 18, weight: 700, color: C.warn });
    });
    withAlpha(ctx, appear(t, 12.8, 0.6), () => {
      text(ctx, 'None of it is logged, so there is no count to show management.', 60, 531, {
        size: 24,
        weight: 700,
        track: '-0.3px',
      });
    });
    text(
      ctx,
      "Illustrative thread. From the team's brief: some cases take up to one week to get the full details.",
      60,
      590,
      { size: 15, color: C.muted },
    );
  }

  function checklist(ctx, x, y, states, title) {
    text(ctx, title, x, y, { size: 22, weight: 700, track: '-0.3px' });
    const items = ['The problem', 'A screenshot', 'What happened recently', 'What was tried'];
    items.forEach((label, i) => {
      const ry = y + 24 + i * 52;
      const s = states[i];
      fillRR(ctx, x, ry, 320, 42, 8, C.card, s ? C.ok : C.line, s ? 2 : 1.5);
      ctx.beginPath();
      ctx.arc(x + 25, ry + 21, 11, 0, Math.PI * 2);
      if (s) {
        ctx.fillStyle = C.ok;
        ctx.fill();
        tick(ctx, x + 25, ry + 21, 14, '#ffffff');
      } else {
        ctx.strokeStyle = C.lineStrong;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      text(ctx, label, x + 48, ry + 27, {
        size: 17,
        weight: s ? 600 : 400,
        color: s ? C.ok : C.muted,
      });
    });
  }

  const FX = 60;
  const FY = 92;
  const FW = 800;
  const SC = FW / 1280;
  function sIntake(ctx, t) {
    sceneLabel(ctx, 'Level 1: log a case', t);
    // which screenshot at which time
    const a2 = easeInOut(prog(t, 5.8, 6.4)); // blocked
    const a3 = easeInOut(prog(t, 10.6, 11.2)); // filled
    const a4 = easeInOut(prog(t, 13.6, 14.2)); // saved
    browser(ctx, FX, FY, FW, 460, {
      url: 'Triago / cases / new',
      draw: (c, x, y) => {
        shot(c, IMG.formEmpty, x, y, SC, 0, 1);
        shot(c, IMG.formBlocked, x, y, SC, 0, a2);
        shot(c, IMG.formFilled, x, y, SC, 0, a3);
        shot(c, IMG.formSaved, x, y, SC, 0, a4);
        // highlight: blocked alert (shot coords 153,163 960x46) and the problem box
        ring(c, x + 153 * SC, y + 163 * SC, 960 * SC, 46 * SC, prog(t, 6.6, 7.0) * (1 - a3), t);
      },
    });
    // title top right
    withAlpha(ctx, appear(t, 0.4, 0.5), () => {
      text(ctx, 'Four details,', 900, 126, { size: 30, weight: 700, track: '-0.6px' });
      text(ctx, 'checked as you type', 900, 162, { size: 30, weight: 700, track: '-0.6px' });
    });
    // checklist states
    const phase = t < 5.8 ? 0 : t < 10.6 ? 1 : 2;
    let states = [false, false, false, false];
    if (phase === 1) states = [true, false, false, false];
    if (phase === 2) {
      states = [true, t > 11.0, t > 11.5, t > 12.0];
    }
    withAlpha(ctx, appear(t, 0.8, 0.5), () => {
      checklist(ctx, 900, 210, states, 'Checklist');
    });
    // blocked stamp
    const ba = appear(t, 6.8, 0.4) * (1 - prog(t, 10.4, 10.8));
    withAlpha(ctx, ba, () => {
      fillRR(ctx, 900, 462, 320, 78, 8, C.errBg, C.err, 2);
      text(ctx, 'Blocked', 916, 492, { size: 18, weight: 700, color: C.err });
      para(ctx, 'Please provide more information.', 916, 516, 290, { size: 16, color: C.err });
    });
    const oa = appear(t, 12.6, 0.4);
    withAlpha(ctx, oa, () => {
      fillRR(ctx, 900, 462, 320, 78, 8, C.okBg, C.ok, 2);
      text(ctx, 'All four provided', 916, 492, { size: 18, weight: 700, color: C.ok });
      para(ctx, 'The case goes through.', 916, 516, 290, { size: 16, color: C.ok });
    });
    withAlpha(ctx, appear(t, 1.0, 0.5) * (1 - prog(t, 5.6, 6.0)), () => {
      para(ctx, 'Nothing filled in yet.', 900, 468, 320, { size: 17, color: C.muted });
    });
    text(ctx, 'Real screens from the running app. Demo case, invented details.', 60, 608, {
      size: 14,
      color: C.muted,
    });
  }

  function sTriage(ctx, t) {
    sceneLabel(ctx, 'Level 2: triage', t);
    const switchA = easeInOut(prog(t, 5.2, 5.9));
    const detail = IMG.l2Detail;
    const viewH = 460;
    const pan = Math.max(0, detail.height * SC - viewH) * easeInOut(prog(t, 7.5, 12.8));
    browser(ctx, FX, FY, FW, viewH, {
      url: switchA < 0.5 ? 'Triago / cases' : 'Triago / cases / 42abd126',
      draw: (c, x, y) => {
        shot(c, IMG.l2List, x, y, SC, 0, 1 - switchA);
        shot(c, detail, x, y, SC, pan, switchA);
        const la = prog(t, 2.4, 2.9) * (1 - switchA);
        ring(c, x + 144 * SC, y + 147 * SC, 420 * SC, 40 * SC, la, t);
      },
    });
    withAlpha(ctx, appear(t, 0.4, 0.5), () => {
      text(ctx, 'Open a case and', 900, 126, { size: 30, weight: 700, track: '-0.6px' });
      text(ctx, 'start working', 900, 162, { size: 30, weight: 700, track: '-0.6px' });
    });
    const lines = [
      [1.2, 'Every logged case in one list'],
      [2.6, 'Filter by New, In progress or Resolved'],
      [6.4, 'Problem, screenshot, what happened, what was tried'],
      [9.2, 'No email back to the user'],
    ];
    lines.forEach(([at, s], i) => {
      const a = appear(t, at, 0.45);
      withAlpha(ctx, a, () => {
        const y = 222 + i * 70;
        ctx.fillStyle = C.teal;
        ctx.fillRect(900, y - 20, 4, 44);
        para(ctx, s, 918, y, 300, { size: 18, lh: 22 });
      });
    });
    text(ctx, 'Real screens from the running app. Demo cases, invented details.', 60, 606, {
      size: 14,
      color: C.muted,
    });
  }

  function sSuggest(ctx, t) {
    sceneLabel(ctx, 'Coming next', t);
    // left column
    withAlpha(ctx, appear(t, 0.3, 0.5), () => {
      chip(ctx, 'Concept mock-up, not built yet', 60, 90, { size: 16 });
      text(ctx, 'Suggested next steps', 60, 175, { size: 36, weight: 700, track: '-0.7px' });
      text(ctx, 'from similar resolved cases', 60, 216, { size: 36, weight: 700, track: '-0.7px' });
    });
    const pts = [
      [1.8, 'Retrieves similar resolved cases'],
      [3.2, 'Cites the cases it used'],
      [4.6, 'Says "no good match" when nothing fits'],
      [6.0, 'Level 2 rates each suggestion'],
      [7.4, 'Level 1 never sees it'],
    ];
    pts.forEach(([at, s], i) => {
      withAlpha(ctx, appear(t, at, 0.45), () => {
        const y = 276 + i * 54;
        ctx.fillStyle = C.teal;
        ctx.fillRect(60, y - 20, 4, 36);
        text(ctx, s, 80, y + 4, { size: 19 });
      });
    });
    // panel
    const px = 530;
    const py = 90;
    const pw = 690;
    const ph = 505;
    withAlpha(ctx, appear(t, 0.8, 0.6), () => {
      fillRR(ctx, px, py, pw, ph, 10, C.card, C.lineStrong, 1.5);
      ctx.fillStyle = C.sunken;
      rr(ctx, px, py, pw, 44, 10);
      ctx.save();
      rr(ctx, px, py, pw, ph, 10);
      ctx.clip();
      ctx.fillRect(px, py, pw, 44);
      ctx.restore();
      text(ctx, 'Level 2 case page: Suggestions', px + 18, py + 28, {
        size: 16,
        weight: 700,
        color: C.muted,
      });
      text(ctx, 'Illustrative content', px + pw - 18, py + 28, {
        size: 14,
        color: C.warn,
        align: 'right',
        weight: 600,
      });
      text(ctx, 'For: VPN drops every 20 to 30 minutes at home (error 809)', px + 24, py + 80, {
        size: 16,
        color: C.muted,
      });
      text(ctx, 'Suggested next steps', px + 24, py + 114, { size: 20, weight: 700 });
    });
    const steps = [
      [2.6, '1', 'Compare the VPN client version with the latest Windows update.', '[1]'],
      [4.2, '2', 'Remove the saved VPN profile and add it again.', '[1] [2]'],
      [5.8, '3', 'Test on a wired link or hotspot to rule out the home router.', '[2]'],
    ];
    steps.forEach(([at, n, s, cite], i) => {
      withAlpha(ctx, appear(t, at, 0.5), () => {
        const y = py + 146 + i * 62;
        ctx.beginPath();
        ctx.arc(px + 40, y + 20, 14, 0, Math.PI * 2);
        ctx.fillStyle = C.teal;
        ctx.fill();
        text(ctx, n, px + 40, y + 26, { size: 16, weight: 700, color: '#fff', align: 'center' });
        para(ctx, s, px + 68, y + 14, 480, { size: 17, lh: 21 });
        ctx.font = `700 15px ${SANS}`;
        const cw = ctx.measureText(cite).width + 14;
        fillRR(ctx, px + pw - 24 - cw, y + 4, cw, 26, 13, C.okBg, C.ok, 1);
        text(ctx, cite, px + pw - 24 - cw / 2, y + 22, {
          size: 15,
          weight: 700,
          color: C.ok,
          align: 'center',
        });
      });
    });
    withAlpha(ctx, appear(t, 7.0, 0.5), () => {
      const y = py + 345;
      ctx.fillStyle = C.line;
      ctx.fillRect(px + 24, y - 14, pw - 48, 1);
      text(ctx, 'Sources', px + 24, y + 12, { size: 16, weight: 700 });
      text(ctx, '[1]  Resolved case: VPN error 809 after an OS update', px + 24, y + 40, {
        size: 15.5,
        color: C.muted,
      });
      text(ctx, '[2]  Resolved case: tunnel drops on home Wi-Fi', px + 24, y + 66, {
        size: 15.5,
        color: C.muted,
      });
      text(ctx, 'Sample cases for the mock-up, not real records.', px + 24, y + 92, {
        size: 13.5,
        color: C.warn,
      });
    });
    withAlpha(ctx, appear(t, 8.4, 0.5), () => {
      const y = py + ph - 52;
      fillRR(ctx, px + pw - 330, y, 140, 36, 6, C.card, C.lineStrong, 1.5);
      text(ctx, 'Helpful', px + pw - 260, y + 24, { size: 16, weight: 600, align: 'center' });
      fillRR(ctx, px + pw - 176, y, 152, 36, 6, C.card, C.lineStrong, 1.5);
      text(ctx, 'Not helpful', px + pw - 100, y + 24, { size: 16, weight: 600, align: 'center' });
      text(ctx, 'Rate this suggestion', px + 24, y + 24, { size: 15, color: C.muted });
    });
  }

  function sDashboard(ctx, t) {
    sceneLabel(ctx, 'Admin: the dashboard', t);
    const viewH = 450;
    const img = IMG.dashboard;
    const pan = Math.max(0, img.height * SC - viewH) * easeInOut(prog(t, 6.5, 10.5));
    const hl = [
      [2.0, 4.8, 160, 160, 960, 160], // status bar
      [4.8, 7.6, 160, 384, 960, 160], // stat tiles
      [7.6, 10.6, 160, 575, 650, 260], // per day
    ];
    browser(ctx, FX, FY, FW, viewH, {
      url: 'Triago / admin / dashboard',
      draw: (c, x, y) => {
        shot(c, img, x, y, SC, pan, appear(t, 0.2, 0.6));
        for (const [a, b, sx, sy, sw, sh] of hl) {
          const on = prog(t, a, a + 0.3) * (1 - prog(t, b - 0.3, b));
          ring(c, x + sx * SC, y + sy * SC - pan, sw * SC, sh * SC, on, t);
        }
      },
    });
    withAlpha(ctx, appear(t, 0.8, 0.5), () => {
      chip(ctx, 'Demo data', FX + FW - 112, FY - 34, { size: 14 });
    });
    withAlpha(ctx, appear(t, 0.4, 0.5), () => {
      text(ctx, 'Count every case,', 900, 126, { size: 30, weight: 700, track: '-0.6px' });
      text(ctx, 'show the workload', 900, 162, { size: 30, weight: 700, track: '-0.6px' });
    });
    const lines = [
      [2.0, 4.8, 'How many cases, and where they stand'],
      [4.8, 7.6, 'How many are unassigned, and how long they wait'],
      [7.6, 10.6, 'When they arrive, day by day'],
    ];
    lines.forEach(([a, b, s], i) => {
      const on = appear(t, a, 0.4);
      const cur = t >= a && t < b;
      withAlpha(ctx, on, () => {
        const y = 228 + i * 84;
        ctx.fillStyle = cur ? C.teal : C.line;
        ctx.fillRect(900, y - 22, 4, 56);
        para(ctx, s, 918, y, 300, {
          size: 18.5,
          lh: 23,
          weight: cur ? 700 : 400,
          color: cur ? C.fg : C.muted,
        });
      });
    });
    withAlpha(ctx, appear(t, 8.4, 0.5), () => {
      fillRR(ctx, 900, 482, 320, 58, 8, C.card, C.line, 1.5);
      para(ctx, 'Counts only. No case text and no screenshots.', 916, 506, 290, {
        size: 16,
        lh: 20,
        color: C.muted,
      });
    });
    text(
      ctx,
      'Real screen from the running app, filled with invented demo cases. Figures are illustrative.',
      60,
      606,
      {
        size: 14,
        color: C.muted,
      },
    );
  }

  function sClose(ctx, t) {
    const size = 120;
    const lockW = size + 30 + 90 * 1.8;
    const mx = W / 2 - lockW / 2;
    mark(ctx, mx, 120, size, 99 + 0 * t);
    withAlpha(ctx, appear(t, 0.1, 0.5), () => {
      ctx.drawImage(
        IMG.wordmark,
        mx + size + 30,
        120 + size / 2 - (34 * 1.8) / 2 + 2,
        90 * 1.8,
        34 * 1.8,
      );
    });
    withAlpha(ctx, appear(t, 0.6, 0.6), () => {
      text(ctx, 'Log it once. Triage it fast.', W / 2, 300, {
        size: 36,
        weight: 700,
        align: 'center',
        track: '-0.6px',
      });
    });
    const colW = 460;
    const lx = W / 2 - colW - 20;
    const rx = W / 2 + 20;
    withAlpha(ctx, appear(t, 1.5, 0.6), () => {
      fillRR(ctx, lx, 350, colW, 190, 10, C.card, C.ok, 2);
      text(ctx, 'Working today', lx + 24, 386, { size: 20, weight: 700, color: C.ok });
      [
        'Level 1 intake with a four-point check',
        'Level 2 case list and triage',
        'Admin dashboard of case counts',
      ].forEach((s, i) => {
        ctx.fillStyle = C.ok;
        ctx.beginPath();
        ctx.arc(lx + 30, 421 + i * 36, 4, 0, Math.PI * 2);
        ctx.fill();
        text(ctx, s, lx + 46, 427 + i * 36, { size: 18 });
      });
    });
    withAlpha(ctx, appear(t, 2.3, 0.6), () => {
      fillRR(ctx, rx, 350, colW, 190, 10, C.card, C.signal, 2);
      text(ctx, 'Coming', rx + 24, 386, { size: 20, weight: 700, color: C.warn });
      [
        'Suggested next steps with citations',
        'Ratings on each suggestion',
        'Measured time saved (not yet tested)',
      ].forEach((s, i) => {
        ctx.fillStyle = C.signal;
        ctx.beginPath();
        ctx.arc(rx + 30, 421 + i * 36, 4, 0, Math.PI * 2);
        ctx.fill();
        text(ctx, s, rx + 46, 427 + i * 36, { size: 18 });
      });
    });
    withAlpha(ctx, appear(t, 3.6, 0.6), () => {
      text(ctx, 'Built at the hackathon', W / 2, 584, {
        size: 18,
        color: C.muted,
        align: 'center',
      });
    });
  }

  const DRAW = {
    title: sTitle,
    problem: sProblem,
    intake: sIntake,
    triage: sTriage,
    suggest: sSuggest,
    dashboard: sDashboard,
    close: sClose,
  };

  function caption(ctx, t) {
    for (const [a, b, s] of CAPTIONS) {
      if (t < a || t > b) continue;
      const al = Math.min(prog(t, a, a + 0.25), 1 - prog(t, b - 0.25, b));
      withAlpha(ctx, al, () => {
        const size = 25;
        const lines = wrap(ctx, s, 1120, size, 600);
        const lh = 32;
        const bh = lines.length * lh + 20;
        ctx.font = `600 ${size}px ${SANS}`;
        const bw = Math.min(1180, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 48);
        const by = H - 24 - bh;
        fillRR(ctx, W / 2 - bw / 2, by, bw, bh, 8, C.fg);
        lines.forEach((l, i) =>
          text(ctx, l, W / 2, by + 10 + 24 + i * lh - 3, {
            size,
            weight: 600,
            color: '#f4f6f5',
            align: 'center',
          }),
        );
      });
      return;
    }
  }

  function render(ctx, tIn) {
    const t = clamp(tIn, 0, DURATION);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);
    const sc = SCENES.find((s) => t >= s.start && t < s.start + s.dur) || SCENES[SCENES.length - 1];
    const lt = t - sc.start;
    // dip through paper between scenes (not at the very start or end)
    let a = 1;
    if (sc.start > 0) a = Math.min(a, prog(lt, 0, 0.35));
    if (sc.start + sc.dur < DURATION) a = Math.min(a, 1 - prog(lt, sc.dur - 0.35, sc.dur));
    ctx.globalAlpha = a;
    DRAW[sc.id](ctx, lt);
    ctx.globalAlpha = 1;
    caption(ctx, t);
    ctx.restore();
  }

  root.TriagoVideo = { W, H, DURATION, SCENES, CAPTIONS, load, render };
})(globalThis);
