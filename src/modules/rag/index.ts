import { fileURLToPath } from 'node:url';
import { HttpError } from '../../middleware/errors.js';
import { requirePermission, secureRouter } from '../../middleware/authz.js';
import { aiRateLimit } from '../../middleware/rate-limit.js';
import { getMyRating, panelRatingFor, type CurrentRating } from '../feedback/ratings.js';
import { getHelpfulness, helpfulnessFor, type Helpfulness } from '../reports/helpfulness.js';
import { getLatestSuggestion, suggestForCase } from './generate.js';
import { renderSuggestionPanel } from './views/suggestion-panel.js';
import type { PanelSuggestion } from './views/suggestion-types.js';

export { renderSuggestionPanel } from './views/suggestion-panel.js';
export type { PanelSuggestion } from './views/suggestion-types.js';

/** Every route here needs this permission (granted to level2 and admin, not level1). */
export const READ_PERMISSION = 'suggestion:read';

export const mountPath = '/suggestions';

/** The two 4.4 functions this router uses (src/modules/rag/generate.ts). Swappable for tests. */
export interface SuggestionService {
  getLatest(caseId: string): Promise<PanelSuggestion | null>;
  generate(caseId: string): Promise<PanelSuggestion>;
  /** The viewer's current rating (5.1). Optional: without it the thumbs show no current rating. */
  getMyRating?(suggestionId: string, principalId: string): Promise<CurrentRating | null>;
  /** The overall helpfulness figure (5.2). Optional: without it the panel shows no figure. */
  getHelpfulness?(): Promise<Helpfulness>;
}

// generate.ts (4.4) opens no database connection and reads no API key when imported: the pool
// and the model client are created on the first call, so this module still boots without them.
const defaultService: SuggestionService = {
  getLatest: (caseId) => getLatestSuggestion(caseId),
  generate: (caseId) => suggestForCase(caseId),
  getMyRating: (suggestionId, principalId) => getMyRating(suggestionId, principalId),
  getHelpfulness: () => getHelpfulness(),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CSS_DIR = fileURLToPath(new URL('../../public/css/', import.meta.url));

function caseIdOf(param: unknown): string {
  if (typeof param !== 'string' || !UUID.test(param)) throw new HttpError(404, 'Case not found');
  return param;
}

/** A NotFound from the generator (unknown case) becomes a 404; anything else stays a 500. */
function asNotFound(err: unknown): unknown {
  const status = (err as { status?: unknown; statusCode?: unknown } | null) ?? {};
  const named = err instanceof Error && /notfound/i.test(err.name);
  return named || status.status === 404 || status.statusCode === 404
    ? new HttpError(404, 'Case not found')
    : err;
}

export function createRagRouter(service: SuggestionService = defaultService) {
  const router = secureRouter();
  const gate = requirePermission(READ_PERMISSION);

  router.get('/assets/suggestions.css', gate, (_req, res, next) => {
    res.sendFile('suggestions.css', { root: CSS_DIR }, (err) => err && next(err));
  });

  router.get('/:caseId', gate, async (req, res) => {
    const caseId = caseIdOf(req.params.caseId);
    const getFigure = service.getHelpfulness?.bind(service);
    const [latest, helpfulness] = await Promise.all([
      service.getLatest(caseId),
      getFigure ? helpfulnessFor(req.principal, getFigure) : undefined,
    ]);
    // Thumbs up/down only for people who may rate (suggestion:rate: Level 2, not admin).
    const rating = latest
      ? await panelRatingFor(req.principal, latest.id, (s, p) =>
          service.getMyRating ? service.getMyRating(s, p) : Promise.resolve(null),
        )
      : undefined;
    res.type('html').send(
      renderSuggestionPanel(latest, {
        csrfToken: String(res.locals.csrfToken ?? ''),
        caseId,
        rating,
        helpfulness,
      }),
    );
  });

  // Generating calls the model: limited per person (src/middleware/rate-limit.ts).
  router.post('/:caseId', gate, aiRateLimit(), async (req, res) => {
    const caseId = caseIdOf(req.params.caseId);
    try {
      await service.generate(caseId);
    } catch (err) {
      throw asNotFound(err);
    }
    res.redirect(303, `/cases/${caseId}`);
  });

  return router;
}

export const router = createRagRouter();
