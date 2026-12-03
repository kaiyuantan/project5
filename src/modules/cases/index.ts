import { secureRouter } from '../../middleware/authz.js';
import { createListRouter } from './list-routes.js';
import { createCasesRouter } from './routes.js';

/**
 * Mounted at /cases by src/modules/register.ts. The create and upload routes come first so
 * their fixed paths ('/new', '/assets/...', '/:caseId/attachments/...') are never shadowed
 * by the '/:caseId' routes of the list router.
 */
export const router = secureRouter();
router.use(createCasesRouter());
router.use(createListRouter());
