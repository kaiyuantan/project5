/**
 * Admin dashboard with nothing in the database: zeros and dashes, never NaN or Infinity.
 * The pure formatters are covered here too.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeWithDb, startTestApp, type TestApp } from '../security/1.8-harness.js';
import {
  formatDuration,
  percent,
  renderDashboard,
} from '../../src/modules/reports/views/dashboard.js';

describe('dashboard formatters', () => {
  it('percent has no divide-by-zero', () => {
    expect(percent(0, 0)).toBeNull();
    expect(percent(1, 3)).toBe(33);
    expect(percent(3, 3)).toBe(100);
  });

  it('formatDuration', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(Number.NaN)).toBe('—');
    expect(formatDuration(30)).toBe('under 1 min');
    expect(formatDuration(12 * 60)).toBe('12 min');
    expect(formatDuration(5.5 * 3600)).toBe('5.5 hours');
    expect(formatDuration(3.25 * 86400)).toBe('3.3 days');
  });

  it('renders an all-zero data set without NaN, Infinity or undefined', () => {
    const html = renderDashboard({
      generatedAt: new Date('2026-12-03T10:00:00Z'),
      total: 0,
      byStatus: { new: 0, in_progress: 0, resolved: 0 },
      createdLast7: 0,
      createdPrev7: 0,
      unassignedOpen: 0,
      medianResolveSeconds: null,
      averageResolveSeconds: null,
      oldestOpenSeconds: null,
      screening: { checks: 0, passed: 0 },
      perDay: Array.from({ length: 14 }, (_, i) => ({
        day: `2026-11-${String(20 + i).padStart(2, '0')}`,
        count: 0,
      })),
      workload: [],
    });
    expect(html).not.toMatch(/NaN|Infinity|undefined|null/);
  });

  it('shows the shared header; the case page script and the ratings card only when given', () => {
    const data = {
      generatedAt: new Date('2026-12-03T10:00:00Z'),
      total: 0,
      byStatus: { new: 0, in_progress: 0, resolved: 0 },
      createdLast7: 0,
      createdPrev7: 0,
      unassignedOpen: 0,
      medianResolveSeconds: null,
      averageResolveSeconds: null,
      oldestOpenSeconds: null,
      screening: { checks: 0, passed: 0 },
      perDay: [],
      workload: [],
    };
    const plain = renderDashboard(data, { csrfToken: 'tok"en' });
    expect(plain).toContain('<a href="/admin/dashboard" aria-current="page">Dashboard</a>');
    expect(plain).toContain('value="tok&quot;en"');
    expect(plain).not.toContain('/cases/assets/page.js');
    expect(plain).not.toContain('Suggestions rated helpful');

    const few = renderDashboard(data, {
      csrfToken: 't',
      canReadCases: true,
      helpfulness: { up: 3, down: 1, total: 4, percent: 75 },
    });
    expect(few).toContain('<script src="/cases/assets/page.js" defer></script>');
    // Below MIN_RATINGS no percentage is shown, only the count.
    expect(few).toMatch(
      /<dt>Suggestions rated helpful<\/dt>\s*<dd>—<\/dd>\s*<dd class="note">Too few ratings yet \(4 so far\)<\/dd>/,
    );
  });

  it('escapes an assignee name', () => {
    const html = renderDashboard({
      generatedAt: new Date(),
      total: 1,
      byStatus: { new: 0, in_progress: 1, resolved: 0 },
      createdLast7: 1,
      createdPrev7: 0,
      unassignedOpen: 0,
      medianResolveSeconds: null,
      averageResolveSeconds: null,
      oldestOpenSeconds: 60,
      screening: { checks: 0, passed: 0 },
      perDay: [{ day: '2026-12-03', count: 1 }],
      workload: [{ name: '<script>alert(1)</script>', open: 1, resolved: 0 }],
    });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

let t: TestApp;

describeWithDb('admin dashboard on an empty database', () => {
  beforeAll(async () => {
    t = await startTestApp('test_1_8_dashboard_empty');
  });
  afterAll(async () => {
    await t?.close();
  });

  it('shows zeros and dashes', async () => {
    const admin = t.client('127.0.9.4');
    await admin.signIn(t.users.admin);
    const r = await admin.request('GET', '/admin/dashboard');
    expect(r.status).toBe(200);
    expect(r.text).not.toMatch(/NaN|Infinity|undefined|null/);
    expect(r.text).toContain('<span class="big-n">0</span> cases logged in total');
    expect(r.text).toContain('0 open, 0 resolved.');
    expect(r.text).toContain('Nothing is waiting');
    expect(r.text).toContain('No case has been resolved yet');
    expect(r.text).toContain('No screening checks yet');
    expect(r.text).toContain('No case has been picked up yet.');
    expect(r.text).toMatch(
      /<dt>Suggestions rated helpful<\/dt>\s*<dd>—<\/dd>\s*<dd class="note">No ratings yet<\/dd>/,
    );
    expect(r.text.match(/<rect class="bar/g)).toHaveLength(14);
  });
});
