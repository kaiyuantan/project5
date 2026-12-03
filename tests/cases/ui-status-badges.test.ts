// Status pills never wrap, and the case list table fits narrow screens.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatDate, statusBadge } from '../../src/modules/cases/views/case-list.js';

const css = readFileSync(join(process.cwd(), 'src/public/css/case-list.css'), 'utf8');
// The status badge itself comes from the brand foundation (docs/BRAND.md).
const components = readFileSync(join(process.cwd(), 'src/public/css/components.css'), 'utf8');
const rule = (selector: string, source = css) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\n)\\s*${escaped} \\{([^}]*)\\}`).exec(source)?.[2] ?? '';
};

describe('status pills', () => {
  it('keep their label on one line', () => {
    expect(rule('.status', components)).toMatch(/white-space: nowrap/);
    // The page stylesheet does not override the brand badge with its own outlined pill.
    expect(css).not.toMatch(/\.status(?:-new|-in_progress|-resolved)?\s*[,{]/);
  });

  it('carry the label as text, so colour is not the only signal', () => {
    expect(statusBadge('in_progress')).toBe(
      '<span class="status status-in_progress">In progress</span>',
    );
    expect(statusBadge('resolved')).toContain('>Resolved</span>');
  });
});

describe('case list table', () => {
  it('stays stacked cards below 48rem and keeps headers on one line', () => {
    expect(css).toContain('@media (min-width: 48rem)');
    expect(css).not.toContain('@media (min-width: 40rem)');
    expect(css).toMatch(/\.case-table th \{\s*white-space: nowrap;/);
  });
});

describe('formatDate', () => {
  it('shows a short UTC date and keeps the exact value in datetime and title', () => {
    const iso = '2026-12-03T07:30:05.123Z';
    expect(formatDate(new Date(iso))).toBe(
      `<time datetime="${iso}" title="${iso}">3 Dec 2026, 07:30 UTC</time>`,
    );
    expect(formatDate(new Date('2027-01-09T23:59:00.000Z'))).toContain('>9 Jan 2027, 23:59 UTC<');
  });

  it('keeps dates on one line in the list and on the case page', () => {
    expect(css).toMatch(/\.case-table time,\s*\.meta time \{\s*white-space: nowrap;/);
  });
});
