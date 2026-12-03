/**
 * Admin dashboard page: an escaped template string like the case pages. Figures only.
 * The look comes from the brand foundation (BRAND_HEAD: base.css and components.css, see
 * docs/BRAND.md) and the shared page header; dashboard.css only adds what is specific to this
 * page (the big total, the status bar, the figure grid and the chart). The CSP allows no inline
 * script or style, so the charts are inline SVG that carry their sizes as attributes and take
 * their colours from the tokens, which also makes them follow dark mode.
 */
import { BRAND_HEAD } from '../../../views/brand.js';
import { renderHeader } from '../../../views/page-header.js';
import { MIN_RATINGS, type Helpfulness } from '../helpfulness.js';
import type { AssigneeLoad, DashboardData, DayCount } from '../queries.js';

/** What the page needs besides the figures: the header links and the optional ratings figure. */
export interface DashboardView {
  /** For the Sign out form in the shared header. */
  csrfToken: string;
  /** "All cases" for people who can read every case, else "My cases". */
  casesLabel?: string;
  /** Shows "Log a case" in the header. Decided by can(principal, 'case:create'). */
  canCreate?: boolean;
  /**
   * Loads the shared Sign out script from the case pages (/cases/assets/page.js). Only when the
   * viewer may read cases, since that route asks for a case read permission.
   */
  canReadCases?: boolean;
  /** Thumbs up and down on AI suggestions, as counts. Left out when not available. */
  helpfulness?: Helpfulness | undefined;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NONE = '—'; // em dash: "no figure", never NaN or 0 that would mislead

const nf = new Intl.NumberFormat('en-GB');
const count = (n: number) => nf.format(n);

/** Whole-number percentage of part in whole, or null when whole is zero. */
export function percent(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null;
}

/** "12 min", "5.5 hours", "3.2 days". Null (nothing to measure) becomes a dash. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return NONE;
  const minutes = seconds / 60;
  if (minutes < 1) return 'under 1 min';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = minutes / 60;
  if (hours < 48) return `${Math.round(hours * 10) / 10} hours`;
  return `${Math.round((hours / 24) * 10) / 10} days`;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function stat(label: string, value: string, note: string, tone = ''): string {
  return `
      <div class="card stat${tone ? ` stat-${tone}` : ''}">
        <dt>${escapeHtml(label)}</dt>
        <dd>${escapeHtml(value)}</dd>
        <dd class="note">${escapeHtml(note)}</dd>
      </div>`;
}

/** Stacked bar: new, in progress, resolved. Widths are numbers in a 0-100 viewBox. */
function statusBar(d: DashboardData): string {
  const parts = [
    ['new', d.byStatus.new],
    ['in_progress', d.byStatus.in_progress],
    ['resolved', d.byStatus.resolved],
  ] as const;
  let x = 0;
  const rects = parts
    .filter(([, n]) => n > 0 && d.total > 0)
    .map(([key, n]) => {
      const w = (n / d.total) * 100;
      const r = `<rect class="seg seg-${key}" x="${x.toFixed(3)}" y="0" width="${w.toFixed(3)}" height="10"/>`;
      x += w;
      return r;
    })
    .join('');
  return `<svg class="status-bar" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <rect class="track" x="0" y="0" width="100" height="10"/>${rects}
      </svg>`;
}

function dayLabel(day: string): string {
  return day.slice(8); // DD
}

/** 14 bars, one per UTC day. Counts are written above the bars; a table below repeats them. */
function perDayChart(days: DayCount[]): string {
  const slot = 30;
  const barW = 22;
  const top = 22;
  const plot = 100;
  const max = Math.max(1, ...days.map((p) => p.count));
  const width = slot * days.length;
  const bars = days
    .map((p, i) => {
      const h = Math.round((p.count / max) * plot);
      const x = i * slot + (slot - barW) / 2;
      const y = top + plot - h;
      const last = i === days.length - 1;
      return `<g>
          <rect class="bar${last ? ' bar-today' : ''}" x="${x}" y="${y}" width="${barW}" height="${h}"/>
          <text class="val" x="${x + barW / 2}" y="${y - 6}" text-anchor="middle">${p.count}</text>
          <text class="day" x="${x + barW / 2}" y="${top + plot + 18}" text-anchor="middle">${escapeHtml(dayLabel(p.day))}</text>
        </g>`;
    })
    .join('');
  const total = days.reduce((s, p) => s + p.count, 0);
  const rows = days
    .map((p) => `<tr><th scope="row">${escapeHtml(p.day)}</th><td>${p.count}</td></tr>`)
    .join('');
  const first = days[0]?.day ?? '';
  const lastDay = days[days.length - 1]?.day ?? '';
  return `<svg class="chart" viewBox="0 0 ${width} ${top + plot + 26}" role="img" aria-labelledby="chart-title chart-desc">
        <title id="chart-title">Cases logged per day, last ${days.length} days</title>
        <desc id="chart-desc">${total} ${plural(total, 'case', 'cases')} between ${escapeHtml(first)} and ${escapeHtml(lastDay)} (UTC). The table below gives each day.</desc>
        <line class="axis" x1="0" y1="${top + plot}" x2="${width}" y2="${top + plot}"/>
        ${bars}
      </svg>
      <details class="as-table">
        <summary>Show as a table</summary>
        <table class="day-table">
          <caption class="visually-hidden">Cases logged per day (UTC)</caption>
          <thead><tr><th scope="col">Day</th><th scope="col">Cases logged</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </details>`;
}

function workloadTable(rows: AssigneeLoad[]): string {
  if (rows.length === 0) {
    return `<div class="empty">
        <h3>Nobody holds a case yet</h3>
        <p>No case has been picked up yet.</p>
        <a class="button secondary" href="/cases">Open the case list</a>
      </div>`;
  }
  const body = rows
    .map(
      (r) =>
        `<tr><th scope="row">${escapeHtml(r.name)}</th><td data-label="Open">${r.open}</td><td data-label="Resolved">${r.resolved}</td></tr>`,
    )
    .join('');
  return `<table class="table load">
        <caption class="visually-hidden">Cases per assignee</caption>
        <thead><tr><th scope="col">Assignee</th><th scope="col">Open</th><th scope="col">Resolved</th></tr></thead>
        <tbody>${body}</tbody>
      </table>`;
}

function weekTrend(now: number, before: number): string {
  if (now === 0 && before === 0) return 'Same as the week before (none)';
  const diff = now - before;
  if (diff === 0) return `Same as the week before (${before})`;
  const word = diff > 0 ? 'more' : 'fewer';
  return `${Math.abs(diff)} ${word} than the week before (${before})`;
}

/** The share of thumbs up, only once there are enough ratings to say something (5.2). */
function helpfulnessStat(h: Helpfulness): string {
  const enough = h.total >= MIN_RATINGS && h.percent !== null;
  const note =
    h.total === 0
      ? 'No ratings yet'
      : enough
        ? `${count(h.up)} of ${count(h.total)} ${plural(h.total, 'rating', 'ratings')} were thumbs up`
        : `Too few ratings yet (${count(h.total)} so far)`;
  return stat('Suggestions rated helpful', enough ? `${h.percent}%` : NONE, note);
}

export function renderDashboard(d: DashboardData, view: DashboardView = { csrfToken: '' }): string {
  const open = d.byStatus.new + d.byStatus.in_progress;
  const resolvedShare = percent(d.byStatus.resolved, d.total);
  const screeningShare = percent(d.screening.passed, d.screening.checks);
  const stamp = d.generatedAt.toISOString().slice(0, 16).replace('T', ' ');

  const legend = [
    ['new', 'New', d.byStatus.new],
    ['in_progress', 'In progress', d.byStatus.in_progress],
    ['resolved', 'Resolved', d.byStatus.resolved],
  ] as const;
  const legendHtml = legend
    .map(
      ([key, label, n]) =>
        `<li><span class="status status-${key}">${label}</span> <strong>${count(n)}</strong></li>`,
    )
    .join('\n          ');

  const oldest =
    d.oldestOpenSeconds === null
      ? stat('Oldest open case', NONE, 'Nothing is waiting', 'good')
      : stat(
          'Oldest open case',
          formatDuration(d.oldestOpenSeconds),
          'Waiting since it was logged',
        );

  const unassigned = stat(
    'Open and unassigned',
    count(d.unassignedOpen),
    d.unassignedOpen === 0
      ? 'Every open case has an owner'
      : `${plural(d.unassignedOpen, 'case has', 'cases have')} no owner yet`,
    d.unassignedOpen > 0 ? 'warn' : 'good',
  );

  const header = renderHeader({
    csrfToken: view.csrfToken,
    casesLabel: view.casesLabel ?? 'All cases',
    canCreate: view.canCreate ?? false,
    canViewDashboard: true,
    current: 'dashboard',
  });
  const script = view.canReadCases ? '\n  <script src="/cases/assets/page.js" defer></script>' : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Dashboard - Triago</title>
  ${BRAND_HEAD}
  <link rel="stylesheet" href="/admin/assets/dashboard.css">${script}
</head>
<body>
  ${header}
  <main id="main" class="page container dash">
    <div class="page-title">
      <div>
        <h1>Team dashboard</h1>
        <p>Counts only, no case text. As of ${escapeHtml(stamp)} UTC.</p>
      </div>
    </div>

    <section class="card hero" aria-labelledby="h-status">
      <h2 id="h-status">Where the cases stand</h2>
      <p class="big"><span class="big-n">${count(d.total)}</span> ${plural(d.total, 'case', 'cases')} logged in total</p>
      ${statusBar(d)}
      <ul class="legend">
          ${legendHtml}
      </ul>
      <p class="hero-note">${count(open)} open, ${count(d.byStatus.resolved)} resolved${
        resolvedShare === null ? '' : ` (${resolvedShare}% resolved)`
      }.</p>
    </section>

    <section class="dash-section" aria-labelledby="h-pace">
      <h2 id="h-pace">Pace and backlog</h2>
      <dl class="stats">${stat('Logged in the last 7 days', count(d.createdLast7), weekTrend(d.createdLast7, d.createdPrev7))}${unassigned}${oldest}${stat(
        'Median time to resolve',
        formatDuration(d.medianResolveSeconds),
        d.medianResolveSeconds === null
          ? 'No case has been resolved yet'
          : `Average ${formatDuration(d.averageResolveSeconds)}`,
      )}${stat(
        'Passed screening',
        screeningShare === null ? NONE : `${screeningShare}%`,
        d.screening.checks === 0
          ? 'No screening checks yet'
          : `${count(d.screening.passed)} of ${count(d.screening.checks)} ${plural(d.screening.checks, 'check', 'checks')}, blocked attempts included`,
      )}${view.helpfulness ? helpfulnessStat(view.helpfulness) : ''}
      </dl>
    </section>

    <section class="card dash-section" aria-labelledby="h-days">
      <h2 id="h-days">Cases logged per day</h2>
      ${perDayChart(d.perDay)}
    </section>

    <section class="dash-section" aria-labelledby="h-load">
      <h2 id="h-load">Who holds what</h2>
      ${workloadTable(d.workload)}
    </section>
  </main>
</body>
</html>
`;
}
