/**
 * Admin dashboard: aggregate case figures for a team manager.
 *
 *   GET /admin/dashboard             report:read (admin only, see docs/SCHEMA.md)
 *   GET /admin/assets/dashboard.css  report:read
 *
 * Mounted at /admin by src/modules/register.ts. Counts only: no case text, screenshots or
 * reporter details ever reach this module's views.
 */
import { fileURLToPath } from 'node:url';
import { principalOf, requirePermission, secureRouter } from '../../middleware/authz.js';
import { can } from '../../permissions/index.js';
import { getHelpfulness, helpfulnessFor, type HelpfulnessLookup } from './helpfulness.js';
import { reportQueries, type ReportQueries } from './queries.js';
import { renderDashboard } from './views/dashboard.js';

export const mountPath = '/admin';

const VIEWS_DIR = fileURLToPath(new URL('./views/', import.meta.url));

export function createReportsRouter(
  queries: ReportQueries = reportQueries,
  helpfulness: HelpfulnessLookup = () => getHelpfulness(),
) {
  const router = secureRouter();
  const canReport = requirePermission('report:read');

  router.get('/assets/dashboard.css', canReport, (_req, res, next) => {
    res.sendFile('dashboard.css', { root: VIEWS_DIR }, (err) => err && next(err));
  });

  router.get('/dashboard', canReport, async (req, res) => {
    const principal = principalOf(req);
    const [data, rated] = await Promise.all([
      queries.dashboard(),
      // Counts only; left out if the viewer lacks suggestion:read or the lookup fails.
      helpfulnessFor(principal, helpfulness),
    ]);
    const readAll = can(principal, 'case:read:all');
    res.set('Cache-Control', 'no-store'); // live numbers, admin only
    res.type('html').send(
      renderDashboard(data, {
        csrfToken: String(res.locals.csrfToken ?? ''),
        casesLabel: readAll ? 'All cases' : 'My cases',
        canCreate: can(principal, 'case:create'),
        canReadCases: readAll || can(principal, 'case:read:own'),
        helpfulness: rated,
      }),
    );
  });

  return router;
}

export const router = createReportsRouter();
