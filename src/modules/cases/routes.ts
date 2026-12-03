import { fileURLToPath } from 'node:url';
import type { QueryResult, QueryResultRow } from 'pg';
import {
  principalOf,
  requireAnyPermission,
  requirePermission,
  secureRouter,
} from '../../middleware/authz.js';
import { getPool } from '../../db/client.js';
import {
  attachmentDownloadHandler,
  detectImageType,
  MAX_UPLOAD_BYTES,
  readMultipartFile,
  saveScreenshot,
  type UploadedFile,
} from './attachments.js';
import {
  CASE_FIELDS,
  renderCaseForm,
  type CaseField,
  type CaseFormValues,
  type CaseFormView,
} from './views/case-form.js';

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
 * Bare minimum so the NOT NULL columns are never fed non-strings or blanks.
 * TODO(2.4): replace with the real validation (lengths, screening, "Please provide more
 * information") in validation.ts.
 */
const MAX_FIELD_CHARS = 5000;

function readValues(body: unknown): CaseFormValues {
  const source = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const out = {} as CaseFormValues;
  for (const field of CASE_FIELDS) {
    const v = source[field];
    out[field] = typeof v === 'string' ? v : '';
  }
  return out;
}

function basicErrors(values: CaseFormValues): CaseFormView['errors'] {
  const errors: NonNullable<CaseFormView['errors']> = {};
  for (const field of CASE_FIELDS) {
    if (values[field].trim() === '') errors[field as CaseField] = 'Please fill this in.';
    else if (values[field].length > MAX_FIELD_CHARS) {
      errors[field as CaseField] = `Please keep this under ${MAX_FIELD_CHARS} characters.`;
    }
  }
  return Object.keys(errors).length > 0 ? errors : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY: CaseFormValues = { problem: '', recent_events: '', what_was_tried: '' };

/** Static files for the form. Served from here until the app has a shared static route. */
const CSS_DIR = fileURLToPath(new URL('../../public/css/', import.meta.url));
const VIEWS_DIR = fileURLToPath(new URL('./views/', import.meta.url));

/** Checked before the case is saved, so a bad file never leaves a case without its screenshot. */
function screenshotError(file: UploadedFile | undefined): string | undefined {
  if (!file) return undefined;
  if (file.bytes.length > MAX_UPLOAD_BYTES) return 'The file is too large (5 MB maximum).';
  if (!detectImageType(file.bytes)) return 'Only PNG, JPEG or WebP images are allowed.';
  return undefined;
}

export function createCasesRouter(
  store: CaseStore = insertCase,
  saveShot: ScreenshotSaver = defaultSaveScreenshot,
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

  router.post('/', gate, async (req, res) => {
    const principal = principalOf(req);
    // Plain form posts are urlencoded (already parsed). With a screenshot the browser script
    // sends multipart, with the CSRF token in the X-CSRF-Token header (the CSRF middleware
    // cannot read a multipart body). We read it here, after the CSRF and permission checks.
    let body: unknown = req.body;
    let file: UploadedFile | undefined;
    if (req.is('multipart/form-data')) {
      const parsed = await readMultipartFile(req);
      body = parsed.fields;
      file = parsed.file && parsed.file.bytes.length > 0 ? parsed.file : undefined;
    }
    const values = readValues(body);
    const fieldErrors = basicErrors(values);
    const shotProblem = screenshotError(file);
    const errors =
      fieldErrors || shotProblem
        ? { ...(fieldErrors ?? {}), ...(shotProblem ? { screenshot: shotProblem } : {}) }
        : undefined;
    if (errors) {
      res
        .status(400)
        .type('html')
        .send(renderCaseForm({ csrfToken: String(res.locals.csrfToken ?? ''), values, errors }));
      return;
    }
    const caseId = await store({
      createdBy: principal.id,
      problem: values.problem.trim(),
      recentEvents: values.recent_events.trim(),
      whatWasTried: values.what_was_tried.trim(),
    });
    // TODO(2.4): make the screenshot required here (the story needs all four details).
    if (file) await saveShot(caseId, file);
    // TODO(2.5): redirect to the case detail page once it exists.
    res.redirect(303, `/cases/new?saved=${caseId}`);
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
