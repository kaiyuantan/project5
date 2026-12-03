/**
 * Task 5.1: rate a suggestion.
 *
 *   POST /feedback/:suggestionId   rating=up|down, reason (optional)   suggestion:rate (Level 2)
 *
 * CSRF is checked by the app-level middleware before this router runs. A suggestion that does
 * not exist, or is on a case the rater may not read, is a 404 and nothing is written.
 * This module declares no permissions: `suggestion:rate` is declared by the rag module.
 */
import { HttpError } from '../../middleware/errors.js';
import { principalOf, requirePermission, secureRouter } from '../../middleware/authz.js';
import { createRateLimiter } from '../../middleware/rate-limit.js';
import { can } from '../../permissions/index.js';
import { RATE_PERMISSION, rateInputSchema, rateSuggestion, type RateInput } from './ratings.js';

export { renderRatingForm, type RatingFormOptions } from './views/rating-form.js';
export { panelRatingFor, type CurrentRating } from './ratings.js';

export const mountPath = '/feedback';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FeedbackService {
  rate(input: RateInput): Promise<{ caseId: string } | null>;
}

const defaultService: FeedbackService = { rate: (input) => rateSuggestion(input) };

export function createFeedbackRouter(service: FeedbackService = defaultService) {
  const router = secureRouter();
  // Per person, so one busy office behind one address is not throttled as a whole.
  const limit = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: (req) => `p:${req.principal?.id ?? req.ip ?? 'unknown'}`,
  });

  router.post('/:suggestionId', requirePermission(RATE_PERMISSION), limit, async (req, res) => {
    const principal = principalOf(req);
    const suggestionId = req.params.suggestionId;
    if (typeof suggestionId !== 'string' || !UUID.test(suggestionId)) {
      throw new HttpError(404, 'Suggestion not found');
    }
    const parsed = rateInputSchema.safeParse(req.body ?? {});
    // A fixed message: never echo (or log) the reason the person typed.
    if (!parsed.success)
      throw new HttpError(400, 'Choose thumbs up or down; keep the reason short');

    const readAll = can(principal, 'case:read:all');
    if (!readAll && !can(principal, 'case:read:own')) {
      throw new HttpError(404, 'Suggestion not found');
    }
    const saved = await service.rate({
      suggestionId,
      principalId: principal.id,
      rating: parsed.data.rating === 'up' ? 1 : -1,
      reason: parsed.data.reason,
      readAll,
    });
    if (!saved) throw new HttpError(404, 'Suggestion not found');
    res.redirect(303, `/cases/${encodeURIComponent(saved.caseId)}`);
  });

  return router;
}

export const router = createFeedbackRouter();
