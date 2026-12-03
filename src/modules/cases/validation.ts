import { detectImageType, MAX_UPLOAD_BYTES, type UploadedFile } from './attachments.js';
import { CASE_FIELDS, type CaseField, type CaseFormValues } from './views/case-form.js';
import type { ScreeningOutcome } from '../screening/index.js';

/** Hard limit per text field. Screening (is it detailed enough?) is separate: see screening/. */
export const MAX_FIELD_CHARS = 5000;

export type CaseErrors = Partial<Record<CaseField | 'screenshot', string>>;

/** Pulls the three text fields out of a parsed body, as strings (anything else becomes ''). */
export function readValues(body: unknown): CaseFormValues {
  const source = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const out = {} as CaseFormValues;
  for (const field of CASE_FIELDS) {
    const v = source[field];
    out[field] = typeof v === 'string' ? v : '';
  }
  return out;
}

/** Rules that are never negotiable: size limits and the screenshot being a real image. */
export function hardErrors(values: CaseFormValues, file: UploadedFile | undefined): CaseErrors {
  const errors: CaseErrors = {};
  for (const field of CASE_FIELDS) {
    if (values[field].length > MAX_FIELD_CHARS) {
      errors[field] = `Please keep this under ${MAX_FIELD_CHARS} characters.`;
    }
  }
  if (file) {
    if (file.bytes.length > MAX_UPLOAD_BYTES)
      errors.screenshot = 'The file is too large (5 MB maximum).';
    else if (!detectImageType(file.bytes)) {
      errors.screenshot = 'Only PNG, JPEG or WebP images are allowed.';
    }
  }
  return errors;
}

export const BLOCKED_MESSAGE = 'Please provide more information';
/** Headline when the only problem is the screenshot (wrong type or too big), not missing detail. */
export const SCREENSHOT_MESSAGE = 'The screenshot could not be used';
export const BLOCKED_DETAIL = 'Each item below says what is missing.';
export const SCREENSHOT_DETAIL =
  'Your text is kept, but choose the screenshot file again, or leave it out (it is optional).';

export interface CaseValidation {
  /** Empty when the case may be saved. */
  errors: CaseErrors;
  /** Banner text for the form, when something blocks the case. */
  summary?: string;
  /** One more sentence under the banner. */
  summaryDetail?: string;
  followUps: string[];
}

/**
 * Combines the hard rules and the screening result. A case is saved only when there are no
 * hard errors and screening says it is complete. Each missing item gets its follow-up question
 * as the message on that field (a hard error on the same field wins).
 */
export function validateCase(
  values: CaseFormValues,
  file: UploadedFile | undefined,
  screening: ScreeningOutcome,
): CaseValidation {
  const errors = hardErrors(values, file);
  const questions = new Map(screening.missing.map((m, i) => [m, screening.follow_up_questions[i]]));
  for (const item of screening.missing) {
    errors[item] ??= questions.get(item) ?? BLOCKED_MESSAGE;
  }
  const keys = Object.keys(errors);
  const blocked = keys.length > 0;
  // Only the screenshot is wrong: say so, rather than claiming details are missing.
  const screenshotOnly = blocked && keys.every((k) => k === 'screenshot');
  return {
    errors,
    ...(blocked
      ? screenshotOnly
        ? { summary: SCREENSHOT_MESSAGE, summaryDetail: SCREENSHOT_DETAIL }
        : { summary: BLOCKED_MESSAGE, summaryDetail: BLOCKED_DETAIL }
      : {}),
    followUps: screening.follow_up_questions,
  };
}
