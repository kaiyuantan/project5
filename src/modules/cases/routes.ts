import { fileURLToPath } from 'node:url';
import type { QueryResult, QueryResultRow } from 'pg';
import {
  principalOf,
  requireAnyPermission,
  requirePermission,
  secureRouter,
} from '../../middleware/authz.js';
import { getPool } from '../../db/client.js';
import { aiRateLimit } from '../../middleware/rate-limit.js';
import { logger } from '../../config/logger.js';
import {
  attachmentDownloadHandler,
  readMultipartFile,
  saveScreenshot,
  UploadError,
  type UploadedFile,
} from './attachments.js';
import { readValues, SCREENSHOT_MESSAGE, validateCase } from './validation.js';
import { renderCaseForm, type CaseFormValues } from './views/case-form.js';
import { recordScreening, screenCase, type ScreeningRecorder } from '../screening/index.js';
import { linkAttemptToCase } from '../selfhelp/store.js';

/** The permission every route in this file names. */
export const CREATE_PERMISSION = 'case:create';

export interface NewCase {
  createdBy: string;
  problem: string;
  recentEvents: string;
  whatWasTried: string;
}

/** Saves a case and returns its id. Swappable so route tests need no database. */
export type CaseStore = (input: NewCase) => Promise<string>;

export interface Queryable {
  query<R extends QueryResultRow>(text: string, values: unknown[]): Promise<QueryResult<R>>;
}

/** Parameterised insert into `cases` (docs/SCHEMA.md 2.1). Status defaults to 'new'. */
export function createInsertCase(db: () => Queryable): CaseStore {
  return async (input) => {
    const result = await db().query<{ id: string }>(
      `INSERT INTO cases (created_by, problem, recent_events, what_was_tried)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
      [input.createdBy, input.problem, input.recentEvents, input.whatWasTried],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Case insert returned no row');
    return row.id;
  };
}

export const insertCase: CaseStore = createInsertCase(getPool);

/**
 * Stores the screenshot for a case that was just created. Swappable so route tests need no
 * database or disk. The default is attachments.ts (task 2.3): real type check, size cap,
 * random name, stored outside the web root.
 */
export type ScreenshotSaver = (caseId: string, file: UploadedFile) => Promise<unknown>;
const defaultSaveScreenshot: ScreenshotSaver = (caseId, file) => saveScreenshot(caseId, file);

/**
 * Links a self-help attempt (8.1) to the case that was just saved: only the person's own
 * attempt, only once. Swappable so route tests need no database.
 */
export type SelfHelpLinker = (
  attemptId: string,
  principalId: string,
  caseId: string,
) => Promise<unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY: CaseFormValues = { problem: '', recent_events: '', what_was_tried: '' };

/** Static files for the form. Served from here until the app has a shared static route. */
const CSS_DIR = fileURLToPath(new URL('../../public/css/', import.meta.url));
const VIEWS_DIR = fileURLToPath(new URL('./views/', import.meta.url));

export function createCasesRouter(
  store: CaseStore = insertCase,
  saveShot: ScreenshotSaver = defaultSaveScreenshot,
  record: ScreeningRecorder = recordScreening,
  linkAttempt: SelfHelpLinker = linkAttemptToCase,
) {
  const router = secureRouter();
  const gate = requirePermission(CREATE_PERMISSION);

  router.get('/new', gate, (req, res) => {
    const saved = typeof req.query.saved === 'string' && UUID.test(req.query.saved);
    res.type('html').send(
      renderCaseForm({
        csrfToken: String(res.locals.csrfToken ?? ''),
        values: EMPTY,
        ...(saved ? { savedId: String(req.query.saved) } : {}),
      }),
    );
  });

  // Submitting screens the case with the model: limited per person (src/middleware/rate-limit.ts).
  router.post('/', gate, aiRateLimit(), async (req, res) => {
    const principal = principalOf(req);
    // Plain form posts are urlencoded (already parsed). With a screenshot the browser script
    // sends multipart, with the CSRF token in the X-CSRF-Token header (the CSRF middleware
    // cannot read a multipart body). We read it here, after the CSRF and permission checks.
    let body: unknown = req.body;
    let file: UploadedFile | undefined;
    if (req.is('multipart/form-data')) {
      try {
        const parsed = await readMultipartFile(req);
        body = parsed.fields;
        file = parsed.file && parsed.file.bytes.length > 0 ? parsed.file : undefined;
      } catch (err) {
        if (!(err instanceof UploadError)) throw err;
        // Too large or malformed: show the form with the message by the screenshot field,
        // not raw JSON. The body was not read, so the typed text cannot be echoed back (the
        // browser script checks the size first and keeps the text in that case).
        res
          .status(err.status === 413 ? 413 : 400)
          .type('html')
          .send(
            renderCaseForm({
              csrfToken: String(res.locals.csrfToken ?? ''),
              values: EMPTY,
              errors: {
                screenshot: `${err.message}. Choose a smaller or different file, or leave it out.`,
              },
              summary: SCREENSHOT_MESSAGE,
              summaryDetail: 'Your text could not be kept, so please fill the form in again.',
            }),
          );
        return;
      }
    }
    const values = readValues(body);
    const outcome = await screenCase(values);
    const check = validateCase(values, file, outcome);
    if (Object.keys(check.errors).length > 0) {
      // A thin case is blocked and not saved, but the attempt is recorded (case_id empty).
      if (!outcome.complete) await record(principal.id, outcome, null);
      res
        .status(400)
        .type('html')
        .send(
          renderCaseForm({
            csrfToken: String(res.locals.csrfToken ?? ''),
            values,
            errors: check.errors,
            ...(check.summary ? { summary: check.summary } : {}),
            ...(check.summaryDetail ? { summaryDetail: check.summaryDetail } : {}),
            // A valid file that came with a blocked case is not kept: ask for it again.
            ...(file && !check.errors.screenshot ? { screenshotDropped: true } : {}),
          }),
        );
      return;
    }
    const caseId = await store({
      createdBy: principal.id,
      problem: values.problem.trim(),
      recentEvents: values.recent_events.trim(),
      whatWasTried: values.what_was_tried.trim(),
    });
    // The screenshot is optional; if one was sent it was already checked above.
    if (file) await saveShot(caseId, file);
    await record(principal.id, outcome, caseId);
    // Optional: the self-help attempt this case follows (8.1). Never fails the submit.
    const attemptId = (body as Record<string, unknown> | null)?.self_help_attempt_id;
    if (typeof attemptId === 'string' && UUID.test(attemptId)) {
      try {
        await linkAttempt(attemptId, principal.id, caseId);
      } catch (err) {
        logger.warn('self-help link failed', {
          reason: err instanceof Error ? err.name : 'unexpected',
        });
      }
    }
    res.redirect(303, `/cases/${caseId}?logged=1`);
  });

  // Screenshots follow their case: Level 1 only their own, Level 2 all (checked in the handler).
  router.get(
    '/:caseId/attachments/:attachmentId',
    requireAnyPermission('case:read:own', 'case:read:all'),
    attachmentDownloadHandler(),
  );

  router.get('/assets/cases.css', gate, (_req, res, next) => {
    res.sendFile('cases.css', { root: CSS_DIR }, (err) => err && next(err));
  });
  router.get('/assets/case-form.client.js', gate, (_req, res, next) => {
    res.sendFile('case-form.client.js', { root: VIEWS_DIR }, (err) => err && next(err));
  });

  return router;
}
