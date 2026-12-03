/**
 * Rule-based screening (task 2.4): is a case detailed enough to triage without going back to
 * the user? Pure functions, no I/O. This is also the fallback when the LLM is unavailable (3.1).
 * Output has the same shape the LLM must return: complete, missing[], follow_up_questions[].
 */

/** The screenshot is optional, so it is never "missing"; only the three text details are required. */
export const SCREENING_ITEMS = ['problem', 'recent_events', 'what_was_tried'] as const;
export type ScreeningItem = (typeof SCREENING_ITEMS)[number];

export interface ScreeningInput {
  problem: string;
  recent_events: string;
  what_was_tried: string;
}

export interface ScreeningResult {
  complete: boolean;
  missing: ScreeningItem[];
  follow_up_questions: string[];
}

/**
 * Minimum content for a text field to count as "provided". These, MIN_WORDS and FILLER_ANSWERS
 * are the single source of truth: the case form renders them as data attributes and its
 * browser script applies the same checks live (case-form.ts, case-form.client.js).
 */
export const MIN_CHARS = { problem: 20, recent_events: 10, what_was_tried: 10 } as const;
export const MIN_WORDS = 3;

/** Answers that are really "no answer". Compared after trimming, lowercasing, dropping punctuation. */
export const FILLER_ANSWERS: readonly string[] = [
  'n/a',
  'na',
  'none',
  'nothing',
  'no',
  'idk',
  'dont know',
  'unknown',
  'not sure',
  'tbc',
  'tba',
  'see above',
  'same',
  'ok',
];
const FILLER = new Set(FILLER_ANSWERS);

export const FOLLOW_UP: Record<ScreeningItem, string> = {
  problem:
    'What exactly is not working, who is affected, and what error message do you see (if any)?',
  recent_events:
    'What changed shortly before this started (an update, a move, new software, a power cut)?',
  what_was_tried: 'What have you already tried, and what happened each time?',
};

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}/\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Why a text field does or does not count as provided, in the order the checks run. */
export type DetailState = 'empty' | 'short' | 'filler' | 'few_words' | 'ok';

export interface DetailAssessment {
  state: DetailState;
  /** Characters after trimming (what MIN_CHARS is compared with). */
  chars: number;
  /** Words after normalising (what MIN_WORDS is compared with). */
  words: number;
}

/** The checks behind isSubstantial, with the reason. The case form's script mirrors this. */
export function assessDetail(text: string, minChars: number): DetailAssessment {
  const trimmed = text.trim();
  const normal = normalise(trimmed);
  const chars = trimmed.length;
  const words = normal === '' ? 0 : normal.split(' ').filter((w) => w !== '').length;
  let state: DetailState = 'ok';
  if (chars === 0) state = 'empty';
  else if (chars < minChars) state = 'short';
  else if (FILLER.has(normal)) state = 'filler';
  else if (words < MIN_WORDS) state = 'few_words';
  return { state, chars, words };
}

/** True when the text gives enough to work with: long enough, a few real words, not filler. */
export function isSubstantial(text: string, minChars: number): boolean {
  return assessDetail(text, minChars).state === 'ok';
}

export function screenByRules(input: ScreeningInput): ScreeningResult {
  const missing: ScreeningItem[] = [];
  if (!isSubstantial(input.problem, MIN_CHARS.problem)) missing.push('problem');
  if (!isSubstantial(input.recent_events, MIN_CHARS.recent_events)) missing.push('recent_events');
  if (!isSubstantial(input.what_was_tried, MIN_CHARS.what_was_tried)) {
    missing.push('what_was_tried');
  }
  return {
    complete: missing.length === 0,
    missing,
    follow_up_questions: missing.map((item) => FOLLOW_UP[item]),
  };
}
