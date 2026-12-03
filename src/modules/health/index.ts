import { allowAnonymous, secureRouter } from '../../middleware/authz.js';

export const router = secureRouter();

/** Liveness check for the host and for tests. Reveals nothing about the system. */
router.get('/', allowAnonymous(), (_req, res) => {
  res.json({ status: 'ok' });
});
