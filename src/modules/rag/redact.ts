/**
 * Task 4.6: remove personal data and secrets from text before it is sent to an LLM.
 *
 * Pure: no I/O, no logging, no global state. Use it on every piece of untrusted text that goes
 * into a prompt (case fields, retrieved documents), right before the prompt is built:
 *
 *   const r = createRedactor();            // one per prompt, so placeholders agree across fields
 *   const problem = r.redact(input.problem);
 *   const docs = retrieved.map((d) => ({ ...d, body: r.redact(d.body), resolution: r.redact(d.resolution) }));
 *
 * Each value is replaced by a stable placeholder such as `[EMAIL_1]`: the same value gets the
 * same placeholder everywhere one redactor is used, so the model can still tell "the same address
 * twice" from "two addresses". To do that a redactor holds the original values in memory for as
 * long as it lives (use one per prompt, then drop it); it never returns, logs or exposes them.
 *
 * What is removed, in this order (earlier rules win where two overlap):
 *   SECRET  private key blocks, JWTs, well-known API key formats, `Bearer`/`Basic` credentials,
 *           user:password in URLs, `password: ...`-style assignments, Windows product keys,
 *           long random-looking tokens
 *   EMAIL   email addresses (and UPNs, which look the same)
 *   MAC     hardware addresses
 *   IP      IPv4 and IPv6 addresses
 *   PHONE   international (+...), (area), US-style and leading-0 national phone numbers
 *   CARD    13 to 19 digit numbers that pass the Luhn check (checked before national phone
 *           shapes, so a card is never mistaken for a phone number)
 *   NUMBER  any other run of 9 or more digits, alone or in groups (ids, account numbers)
 *
 * Deliberately kept, because a technician needs them and they are not personal: dates
 * (2026-12-03), times, version numbers (16.0.17328.20142), error codes (0x80070005, E42),
 * KB numbers, GUIDs. Decimal error codes of 9 or more digits (-2147024891) do get redacted as
 * NUMBER: privacy wins over the rare decimal code. Names and usernames are not detected (no
 * reliable pattern), nor are digits outside ASCII; prompts must still treat all of this text as
 * untrusted data.
 *
 * Placeholders are numbered per kind in the order values are found (rule by rule), not in the
 * order they appear in the text.
 *
 * Case text is attacker-controlled, so the patterns are written to avoid catastrophic
 * backtracking: most can only start at the beginning of a run of their characters, and none has
 * nested ambiguous quantifiers. A test runs large hostile inputs against a time limit.
 */
import { isIP } from 'node:net';

export const REDACTION_KINDS = ['SECRET', 'EMAIL', 'MAC', 'IP', 'PHONE', 'CARD', 'NUMBER'] as const;
export type RedactionKind = (typeof REDACTION_KINDS)[number];

export interface Redactor {
  /** Returns `text` with every detected value replaced by its placeholder. Non-strings give ''. */
  redact(text: unknown): string;
  /** How many distinct values of each kind this redactor has replaced so far. */
  counts(): Record<RedactionKind, number>;
}

/**
 * A rule: a global regex, and a function that decides what a match becomes. The function gets
 * `ph(kind, key)` for a placeholder and returns the replacement, or null to keep the match.
 */
interface Rule {
  re: RegExp;
  apply(match: string, groups: (string | undefined)[], ph: Placeholder): string | null;
}
type Placeholder = (kind: RedactionKind, key: string) => string;

const secret: Rule['apply'] = (m, _g, ph) => ph('SECRET', m);

/** Luhn checksum, used to tell card numbers from other long numbers. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** 555-123-4567, 555.123.4567, 555 123 4567. */
const US_PHONE = /^\d{3}[-. ]\d{3}[-. ]\d{4}$/;
/** National numbers with a leading 0: 020 7946 0958, 07700 900123, 0612345678. */
const NATIONAL_PHONE = /^0\d{2,4}[ -]?\d{3,4}[ -]?\d{3,4}$/;

const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

/** A value after `password is` must look like one (a digit or a symbol), not a plain word. */
function looksLikePassword(value: string): boolean {
  return /[^A-Za-z]/.test(value);
}

const RULES: readonly Rule[] = [
  // --- Secrets ---------------------------------------------------------------------------------
  {
    // Unterminated blocks (a truncated paste) are removed to the end of the text.
    re: /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
    apply: secret,
  },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, apply: secret }, // JWT
  {
    // OpenAI/Anthropic/Stripe style, GitHub, GitLab, Slack, AWS access key ids, Google API keys.
    re: /\b(?:(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})/g,
    apply: secret,
  },
  {
    re: /\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    apply: (_m, [scheme, space, value], ph) => `${scheme}${space}${ph('SECRET', value!)}`,
  },
  {
    // scheme://user:password@host keeps the scheme and host, drops the credentials.
    re: /\b([a-z][a-z0-9+.-]{0,20}:\/\/)([^\s:@/]{1,200}:[^\s@/]{1,200})@/gi,
    apply: (_m, [scheme, creds], ph) => `${scheme}${ph('SECRET', creds!)}@`,
  },
  {
    // `password: x`, `api_key=x`, `my PIN is 4821`. The label stays so the model knows what was
    // there. With `is`/`was` the value must look like a password, so "password was reset" stays.
    re: /\b(passwords?|passwd|pwd|passcode|passphrase|pin|secret|client[_ -]?secret|api[_ -]?key|access[_ -]?key|auth[_ -]?token|access[_ -]?token|token)(\s*[:=]\s*|\s+(?:is|was)\s+)("[^"\n]{1,200}"|'[^'\n]{1,200}'|[^\s"',;]{1,200})/gi,
    apply: (_m, [label, sep, rawValue], ph) => {
      // An earlier rule (API key format, Bearer) already replaced this value with a placeholder.
      // Leave it: re-redacting would strip the placeholder's own `]` and re-append it twice.
      if (/^(["']?)\[[A-Z]+_\d+\]\1[.,;:)\]]*$/.test(rawValue!)) return null;
      // Sentence punctuation after the value stays; `!` and `?` are often part of a password.
      const value = rawValue!.replace(/[.,;:)\]]+$/, '');
      if (value === '') return null;
      if (!/[:=]/.test(sep!) && !looksLikePassword(value)) return null;
      return `${label}${sep}${ph('SECRET', value)}${rawValue!.slice(value.length)}`;
    },
  },
  { re: /\b[A-Z0-9]{5}(?:-[A-Z0-9]{5}){4}\b/g, apply: secret }, // Windows product key
  {
    // Long random-looking tokens: mixed case with digits, or long hex. GUIDs with dashes stay.
    re: /(?<![A-Za-z0-9+=_-])[A-Za-z0-9+=_-]{32,}(?![A-Za-z0-9+=_-])/g,
    apply: (m, _g, ph) => {
      const hex = /^[0-9a-f]{32,}$/i.test(m);
      const mixed = count(m, /\d/g) >= 2 && count(m, /[A-Z]/g) >= 2 && count(m, /[a-z]/g) >= 2;
      return hex || mixed ? ph('SECRET', m) : null;
    },
  },

  // --- Contact details ---------------------------------------------------------------------------
  {
    re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])/g,
    apply: (m, _g, ph) => ph('EMAIL', m.toLowerCase()),
  },

  // --- Network addresses -------------------------------------------------------------------------
  {
    re: /(?<![\w:-])[0-9A-Fa-f]{2}([:-])[0-9A-Fa-f]{2}(?:\1[0-9A-Fa-f]{2}){4}(?![\w:-])/g,
    apply: (m, _g, ph) => ph('MAC', m.toLowerCase().replace(/-/g, ':')),
  },
  {
    // Candidates with at least two colons; net.isIP decides (so 10:30:45 stays a time).
    re: /(?<![\w:.])(?:[0-9A-Fa-f]{0,4}:){2,7}(?:[0-9A-Fa-f]{1,4}|\d{1,3}(?:\.\d{1,3}){3})?(?![\w:])/g,
    apply: (m, _g, ph) =>
      /[0-9A-Fa-f]/.test(m) && isIP(m) === 6 ? ph('IP', m.toLowerCase()) : null,
  },
  {
    re: /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w]|\.\d)/g,
    apply: (m, _g, ph) => ph('IP', m),
  },

  // --- Phone numbers -----------------------------------------------------------------------------
  {
    // +44 20 7946 0958, +1 (555) 123-4567, +4915123456789: 7 to 15 digits after the +.
    re: /(?<![\w+])\+\d(?:[ .()-]{0,2}\d){6,14}(?!\d)/g,
    apply: (m, _g, ph) => ph('PHONE', m.replace(/\D/g, '')),
  },
  {
    re: /(?<![\w(])\(\d{2,5}\)[ .-]?\d{3,4}[ .-]?\d{3,4}(?!\d)/g, // (555) 123-4567
    apply: (m, _g, ph) => ph('PHONE', m.replace(/\D/g, '')),
  },

  // --- Long numbers: cards, ids, account numbers -------------------------------------------------
  {
    // One run of digits, or 3+ groups joined by the same separator (4111 1111 1111 1111,
    // 123-45-6789). A date like 2026-12-03 has only 8 digits, so it stays. It may start right
    // after a letter or a dash (ID4111..., card-4111...), but not inside a number or a version.
    re: /(?<![\d.])(?:\d{9,}|\d{2,6}([ -])\d{2,6}(?:\1\d{2,6})+)(?!\d|[.-]\d)/g,
    apply: (m, _g, ph) => {
      const digits = m.replace(/\D/g, '');
      if (digits.length < 9) return null;
      if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return ph('CARD', digits);
      if (US_PHONE.test(m) || NATIONAL_PHONE.test(m)) return ph('PHONE', digits);
      return ph('NUMBER', digits);
    },
  },
  // Phone shapes the number rule did not take (dots as separators, two groups).
  {
    re: /(?<![\w.-])\d{3}[-. ]\d{3}[-. ]\d{4}(?![\w]|[.-]\d)/g, // US_PHONE, unanchored
    apply: (m, _g, ph) => ph('PHONE', m.replace(/\D/g, '')),
  },
  {
    re: /(?<![\w.-])0\d{2,4}[ -]?\d{3,4}[ -]?\d{3,4}(?![\w]|[.-]\d)/g, // NATIONAL_PHONE, unanchored
    apply: (m, _g, ph) => ph('PHONE', m.replace(/\D/g, '')),
  },
];

/** A redactor whose placeholders stay the same across every text it is given. */
export function createRedactor(): Redactor {
  const seen = new Map<string, string>();
  const totals = Object.fromEntries(REDACTION_KINDS.map((k) => [k, 0])) as Record<
    RedactionKind,
    number
  >;
  const ph: Placeholder = (kind, key) => {
    const id = `${kind}\u0000${key}`;
    let out = seen.get(id);
    if (out === undefined) {
      totals[kind] += 1;
      out = `[${kind}_${totals[kind]}]`;
      seen.set(id, out);
    }
    return out;
  };

  return {
    redact(text) {
      if (typeof text !== 'string') return '';
      let out = text;
      for (const rule of RULES) {
        out = out.replace(rule.re, (match: string, ...rest: unknown[]) => {
          // replace() passes the groups, then offset, input (and named groups when present).
          const groups = rest.slice(0, -2) as (string | undefined)[];
          return rule.apply(match, groups, ph) ?? match;
        });
      }
      return out;
    },
    counts: () => ({ ...totals }),
  };
}

/** One-off redaction of a single text. Use `createRedactor` when several texts form one prompt. */
export function redactPersonalData(text: unknown): string {
  return createRedactor().redact(text);
}

/**
 * Redacts every string field of a record with one redactor, so placeholders agree between
 * fields. Non-string values become ''. Returns a new object; the input is not changed.
 */
export function redactFields<K extends string>(
  fields: Readonly<Record<K, unknown>>,
  redactor: Redactor = createRedactor(),
): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const key of Object.keys(fields) as K[]) out[key] = redactor.redact(fields[key]);
  return out;
}
