import { fileURLToPath } from 'node:url';
import { HttpError } from '../../middleware/errors.js';
import { requirePermission, secureRouter } from '../../middleware/authz.js';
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
}

/** The 4.4 module (src/modules/rag/generate.ts), typed here because it may not be merged yet. */
interface GenerateModule {
  getLatestSuggestion(caseId: string): Promise<PanelSuggestion | null>;
  suggestForCase(caseId: string): Promise<PanelSuggestion>;
}
const GENERATE_MODULE = './generate.js';
// Loaded on first use so this module boots without a database or an API key.
// TODO(after 4.4 merges): replace with a static import from './generate.js'.
const loadGenerate = () => import(GENERATE_MODULE) as Promise<GenerateModule>;

const defaultService: SuggestionService = {
  async getLatest(caseId) {
    return (await loadGenerate()).getLatestSuggestion(caseId);
  },
  async generate(caseId) {
    return (await loadGenerate()).suggestForCase(caseId);
  },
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
    const latest = await service.getLatest(caseId);
    res.type('html').send(
      renderSuggestionPanel(latest, {
        csrfToken: String(res.locals.csrfToken ?? ''),
        caseId,
      }),
    );
  });

  router.post('/:caseId', gate, async (req, res) => {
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
