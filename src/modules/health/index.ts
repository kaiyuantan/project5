import { Router } from 'express';

export const router = Router();

/** Liveness check for the host and for tests. Reveals nothing about the system. */
router.get('/', (_req, res) => {
  res.json({ status: 'ok' });
});
