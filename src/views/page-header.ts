/**
 * The header shared by every signed-in page: skip link, logo, the links this person may use,
 * and a Sign out form (POST /logout with the CSRF token). Styled by components.css (.site-header,
 * .site-nav), so the page must load BRAND_HEAD and put its content in <main id="main">.
 * No inline script or style (the CSP forbids them). The page's own script, if it loads one,
 * makes Sign out land on the login page; without it the form still posts and ends the session.
 */
import { brandLink } from './brand.js';

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface PageHeaderOptions {
  csrfToken: string;
  /** Text of the link to the case list: "My cases" (default) or "All cases". */
  casesLabel?: string;
  /** Show the "Log a case" link. Decided by can(principal, 'case:create'). */
  canCreate?: boolean;
  /** Show the "Dashboard" link (/admin/dashboard). Decided by can(principal, 'report:read'). */
  canViewDashboard?: boolean;
  /** Which link is the current page, so it can be marked for screen readers. */
  current?: 'cases' | 'new' | 'dashboard';
}

export function renderHeader(options: PageHeaderOptions): string {
  const mark = (page: NonNullable<PageHeaderOptions['current']>) =>
    options.current === page ? ' aria-current="page"' : '';
  const links = [
    `<li><a href="/cases"${mark('cases')}>${escapeHtml(options.casesLabel ?? 'My cases')}</a></li>`,
    ...(options.canCreate ? [`<li><a href="/cases/new"${mark('new')}>Log a case</a></li>`] : []),
    ...(options.canViewDashboard
      ? [`<li><a href="/admin/dashboard"${mark('dashboard')}>Dashboard</a></li>`]
      : []),
  ].join('\n          ');
  return `<a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <div class="container">
      ${brandLink()}
      <nav aria-label="Main">
        <ul class="site-nav">
          ${links}
          <li>
            <form method="post" action="/logout" class="signout" data-signout>
              <input type="hidden" name="_csrf" value="${escapeHtml(options.csrfToken)}">
              <button type="submit">Sign out</button>
            </form>
          </li>
        </ul>
      </nav>
    </div>
  </header>`;
}
