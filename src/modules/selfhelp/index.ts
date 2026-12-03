/**
 * Task 8.1: Level 1 self-help suggestions.
 *
 *   POST /self-help                     draft text -> steps to try        selfhelp:use (Level 1)
 *   POST /self-help/:attemptId/outcome  worked | did_not_work             selfhelp:use (Level 1)
 *   GET  /self-help/assets/...          the form script and stylesheet    selfhelp:use
 *
 * Level 1 gets STEPS ONLY. No case titles, case text, document ids, scores or model name ever
 * leave this module: other people's case data must never reach Level 1. CSRF is checked by the
 * app-level middleware (X-CSRF-Token header) before these handlers run.
 */
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { HttpError } from '../../middleware/errors.js';
import { principalOf, requirePermission, secureRouter } from '../../middleware/authz.js';
import { aiRateLimit } from '../../middleware/rate-limit.js';
import type { RequestHandler } from 'express';
import { screenByRules } from '../screening/rules.js';
import { suggestFromDraft, type DraftSuggestion } from '../rag/generate.js';
import { defaultStore, type SelfHelpStore } from './store.js';

export { renderSelfHelpHead, renderSelfHelpSection } from './views/section.js';

export const mountPath = '/self-help';
export const USE_PERMISSION = 'selfhelp:use';
export const MAX_FIELD_CHARS = 5000;
export const MAX_ATTEMPTS_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIEWS_DIR = fileURLToPath(new URL('./views/', import.meta.url));

export type Suggester = (draft: {
  problem: string;
  recent_events: string;
  what_was_tried: string;
}) => Promise<DraftSuggestion>;

const defaultSuggester: Suggester = (draft) => suggestFromDraft(draft, { audience: 'level1' });

const draftSchema = z.object({
  problem: z.string().max(MAX_FIELD_CHARS),
  recent_events: z.string().max(MAX_FIELD_CHARS),
  what_was_tried: z.string().max(MAX_FIELD_CHARS),
});
const outcomeSchema = z.object({ outcome: z.enum(['worked', 'did_not_work']) });

export interface SelfHelpDeps {
  store?: SelfHelpStore;
  suggester?: Suggester;
  clock?: () => Date;
  /** Per-person burst limit on the model route (src/middleware/rate-limit.ts). Tests pass a no-op. */
  rateLimit?: RequestHandler;
}

export function createSelfHelpRouter(deps: SelfHelpDeps = {}) {
  const store = deps.store ?? defaultStore;
  const suggest = deps.suggester ?? defaultSuggester;
  const clock = deps.clock ?? (() => new Date());
  const router = secureRouter();
  const gate = requirePermission(USE_PERMISSION);
  const limit = deps.rateLimit ?? aiRateLimit();

  router.post('/', gate, limit, async (req, res) => {
    const principal = principalOf(req);
    const parsed = draftSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const draft = parsed.data;

    // Rules only, no model: a thin case gives retrieval nothing to work with.
    const screening = screenByRules(draft);
    if (!screening.complete) {
      res.status(400).json({ error: 'more_information', questions: screening.follow_up_questions });
      return;
    }

    const since = new Date(clock().getTime() - HOUR_MS);
    if ((await store.countRecent(principal.id, since)) >= MAX_ATTEMPTS_PER_HOUR) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }

    const result = await suggest(draft);
    const attemptId = await store.insertAttempt({
      createdBy: principal.id,
      problem: draft.problem,
      recentEvents: draft.recent_events,
      whatWasTried: draft.what_was_tried,
      steps: result.steps.join('\n'),
      citedDocumentIds: result.citedDocumentIds,
      noGoodMatch: result.noGoodMatch,
      model: result.model,
    });
    // Nothing else: no titles, document ids, scores or model name.
    res.json({ attemptId, steps: result.steps, noGoodMatch: result.noGoodMatch });
  });

  router.post('/:attemptId/outcome', gate, async (req, res) => {
    const principal = principalOf(req);
    const attemptId = req.params.attemptId;
    if (typeof attemptId !== 'string' || !UUID.test(attemptId)) {
      throw new HttpError(404, 'Not found');
    }
    const parsed = outcomeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const own = await store.findOwn(attemptId, principal.id);
    if (!own) throw new HttpError(404, 'Not found');
    if (own.answered) throw new HttpError(409, 'Already answered');
    const saved = await store.recordOutcome(attemptId, principal.id, parsed.data.outcome);
    if (!saved) throw new HttpError(409, 'Already answered');
    res.json({ ok: true });
  });

  router.get('/assets/selfhelp.client.js', gate, (_req, res, next) => {
    res.sendFile('selfhelp.client.js', { root: VIEWS_DIR }, (err) => err && next(err));
  });
  router.get('/assets/selfhelp.css', gate, (_req, res, next) => {
    res.sendFile('selfhelp.css', { root: VIEWS_DIR }, (err) => err && next(err));
  });

  return router;
}

export const router = createSelfHelpRouter();
