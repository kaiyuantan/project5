/**
 * Task 2.5: list, detail and status change. Composed with the create/upload routes in index.ts.
 *
 *   GET  /                own cases (case:read:own) or every case (case:read:all)
 *   GET  /:caseId         one case; someone else's case is the same 404 as a missing one
 *   POST /:caseId/status  Level 2 only (case:update:status), CSRF-protected by the app
 */
import { fileURLToPath } from 'node:url';
import type { Request } from 'express';
import { HttpError } from '../../middleware/errors.js';
import {
  principalOf,
  requireAnyPermission,
  requirePermission,
  secureRouter,
} from '../../middleware/authz.js';
import { can, type Principal } from '../../permissions/index.js';
import { mayReadCase } from './attachments.js';
import { caseQueries, isCaseStatus, type CaseDetail, type CaseQueries } from './queries.js';
import { renderCaseDetail, type CaseDetailView } from './views/case-detail.js';
import { renderCaseList } from './views/case-list.js';
import { logger } from '../../config/logger.js';
import { getLatestSuggestion } from '../rag/generate.js';
import { getHelpfulness, helpfulnessFor, type HelpfulnessLookup } from '../reports/helpfulness.js';
import { getMyRating, panelRatingFor, type CurrentRating } from '../feedback/ratings.js';
import { renderSuggestionPanel } from '../rag/views/suggestion-panel.js';
import type { PanelSuggestion } from '../rag/views/suggestion-types.js';

/** Looks up the newest stored suggestion for a case. Swappable so tests need no database. */
export type SuggestionLookup = (caseId: string) => Promise<PanelSuggestion | null>;

/** Looks up this person's current rating of a suggestion (5.1). Swappable for tests. */
export type RatingLookup = (
  suggestionId: string,
  principalId: string,
) => Promise<CurrentRating | null>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RESOLUTION_CHARS = 5000;
const CSS_DIR = fileURLToPath(new URL('../../public/css/', import.meta.url));
const VIEWS_DIR = fileURLToPath(new URL('./views/', import.meta.url));

export function createListRouter(
  queries: CaseQueries = caseQueries,
  latestSuggestion: SuggestionLookup = (caseId) => getLatestSuggestion(caseId),
  helpfulness: HelpfulnessLookup = () => getHelpfulness(),
  myRating: RatingLookup = (suggestionId, principalId) => getMyRating(suggestionId, principalId),
) {
  const router = secureRouter();
  const canRead = requireAnyPermission('case:read:own', 'case:read:all');

  router.get('/assets/case-list.css', canRead, (_req, res, next) => {
    res.sendFile('case-list.css', { root: CSS_DIR }, (err) => err && next(err));
  });

  // The Sign out script (shared with the case form's script file) for the list and detail pages.
  router.get('/assets/page.js', canRead, (_req, res, next) => {
    res.sendFile('case-form.client.js', { root: VIEWS_DIR }, (err) => err && next(err));
  });

  router.get('/', canRead, async (req, res) => {
    const principal = principalOf(req);
    const all = can(principal, 'case:read:all');
    const status = isCaseStatus(req.query.status) ? req.query.status : undefined;
    // Level 1 is limited to their own cases in the query itself, not only in the view.
    const list = await queries.list({
      ...(all ? {} : { createdBy: principal.id }),
      ...(status ? { status } : {}),
    });
    res.type('html').send(
      renderCaseList({
        scope: all ? 'all' : 'own',
        list,
        filter: status,
        canCreate: can(principal, 'case:create'),
        canUpdateStatus: can(principal, 'case:update:status'),
        canViewDashboard: can(principal, 'report:read'),
        csrfToken: String(res.locals.csrfToken ?? ''),
      }),
    );
  });

  /** Loads a case the caller may read. Missing, malformed and not-yours are all the same 404. */
  async function loadReadable(req: Request): Promise<{ principal: Principal; detail: CaseDetail }> {
    const principal = principalOf(req);
    const caseId = req.params.caseId;
    if (typeof caseId !== 'string' || !UUID.test(caseId)) throw new HttpError(404, 'Not found');
    const detail = await queries.get(caseId);
    if (!detail || !mayReadCase(principal, detail.createdBy)) throw new HttpError(404, 'Not found');
    return { principal, detail };
  }

  function detailView(
    detail: CaseDetail,
    principal: Principal,
    csrfToken: unknown,
    extra: Partial<CaseDetailView> = {},
  ): CaseDetailView {
    return {
      detail,
      csrfToken: String(csrfToken ?? ''),
      canUpdateStatus: can(principal, 'case:update:status'),
      backLabel: can(principal, 'case:read:all') ? 'All cases' : 'My cases',
      canCreate: can(principal, 'case:create'),
      canViewDashboard: can(principal, 'report:read'),
      viewerId: principal.id,
      ...extra,
    };
  }

  /**
   * The suggestion panel, for viewers with suggestion:read only (Level 2 and admin). Level 1
   * never gets it and the lookup is not even called. If the lookup fails the case page still
   * works, without the panel. The thumbs (5.1) show only for people with suggestion:rate
   * (Level 2; admin reads suggestions but does not rate them), with their current rating.
   */
  async function suggestionPanel(
    principal: Principal,
    caseId: string,
    csrfToken: unknown,
  ): Promise<string | undefined> {
    if (!can(principal, 'suggestion:read')) return undefined;
    try {
      // The figure (5.2) never throws: on failure the panel shows without it.
      const [latest, figure] = await Promise.all([
        latestSuggestion(caseId),
        helpfulnessFor(principal, helpfulness),
      ]);
      // If only the rating lookup fails, the panel still shows, without the thumbs.
      const rating = latest
        ? await panelRatingFor(principal, latest.id, myRating).catch((err: unknown) => {
            logger.warn('suggestion rating unavailable', {
              reason: err instanceof Error ? err.name : 'unknown',
            });
            return undefined;
          })
        : undefined;
      return renderSuggestionPanel(latest, {
        csrfToken: String(csrfToken ?? ''),
        caseId,
        rating,
        helpfulness: figure,
      });
    } catch (err) {
      logger.warn('suggestion panel unavailable', {
        reason: err instanceof Error ? err.name : 'unknown',
      });
      return undefined;
    }
  }

  router.get('/:caseId', canRead, async (req, res) => {
    const { principal, detail } = await loadReadable(req);
    const panel = await suggestionPanel(principal, detail.id, res.locals.csrfToken);
    // Only the exact flags we redirect with count; anything else is ignored.
    const logged = req.query.logged === '1';
    const notice = logged
      ? 'Case logged.'
      : req.query.updated === '1'
        ? 'Status saved.'
        : undefined;
    res.type('html').send(
      renderCaseDetail(
        detailView(detail, principal, res.locals.csrfToken, {
          notice,
          logged,
          suggestionPanel: panel,
        }),
      ),
    );
  });

  router.post('/:caseId/status', requirePermission('case:update:status'), async (req, res) => {
    const { principal, detail } = await loadReadable(req);
    const body: Record<string, unknown> =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const status = body.status;
    const rawResolution = typeof body.resolution === 'string' ? body.resolution : '';
    const resolution = rawResolution.trim();

    let error: string | undefined;
    if (!isCaseStatus(status)) error = 'Choose a status.';
    else if (status === 'resolved' && resolution === '') {
      error = 'Please say what fixed it before resolving the case.';
    } else if (resolution.length > MAX_RESOLUTION_CHARS) {
      error = `Please keep this under ${MAX_RESOLUTION_CHARS} characters.`;
    }
    if (error !== undefined || !isCaseStatus(status)) {
      const panel = await suggestionPanel(principal, detail.id, res.locals.csrfToken);
      res
        .status(400)
        .type('html')
        .send(
          renderCaseDetail(
            detailView(detail, principal, res.locals.csrfToken, {
              suggestionPanel: panel,
              error: error ?? 'Choose a status.',
              draft: {
                status: typeof status === 'string' ? status : detail.status,
                resolution: rawResolution,
              },
            }),
          ),
        );
      return;
    }

    const changed = await queries.changeStatus({
      caseId: detail.id,
      status,
      resolution: resolution === '' ? null : resolution,
      assignTo: body.assign_to_me === '1' ? principal.id : null,
    });
    if (!changed) throw new HttpError(404, 'Not found');
    res.redirect(303, `/cases/${detail.id}?updated=1`);
  });

  return router;
}
