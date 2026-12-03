/**
 * The case form checklist must say what the server will say. It is judged by the screening
 * rules (rules.ts), its thresholds come from one place, the browser script applies the same
 * checks, and after a blocked submit the items the server found thin are marked in text.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  assessDetail,
  FILLER_ANSWERS,
  isSubstantial,
  MIN_CHARS,
  MIN_WORDS,
  screenByRules,
  SCREENING_ITEMS,
  type DetailAssessment,
} from '../../src/modules/screening/rules.js';
import {
  buildChecklist,
  CASE_FIELDS,
  detailStatus,
  FLAG_TEXT,
  FLAGGED_STATUS,
  progressText,
  renderCaseForm,
  type CaseFormValues,
} from '../../src/modules/cases/views/case-form.js';
import { validateCase } from '../../src/modules/cases/validation.js';
import type { ScreeningOutcome } from '../../src/modules/screening/index.js';

const empty: CaseFormValues = { problem: '', recent_events: '', what_was_tried: '' };
const GOOD: CaseFormValues = {
  problem: 'Printer on floor two shows offline for the whole team',
  recent_events: 'Desks were moved last Friday',
  what_was_tried: 'Rebooted the printer and the PC',
};
/** Every box has something in it, but nothing the server would accept. */
const THIN: CaseFormValues = {
  problem: 'printer broken',
  recent_events: 'n/a',
  what_was_tried: 'restarted',
};

/** Texts that exercise every branch: empty, short, filler, few words, unicode, punctuation. */
const SAMPLES = [
  '',
  '   ',
  'x',
  'printer broken',
  'n/a',
  'N/A!!!!!!!!!!!!!!!!!!!!',
  'none.......................',
  'see above, see above',
  'twowordsonly reallylongwordshere',
  'Printer offline for the whole team',
  '\n\t tabs and new lines here \n',
  'a/b c/d e/f g/h',
  'Le café est fermé depuis hier',
  'Désks møved 😀 ok fine',
  '😀😀😀😀😀😀😀😀😀😀😀',
  '1234567890 12',
  '-- -- -- -- -- -- -- --',
  // What a browser sends for a two-line answer (line breaks arrive as CRLF).
  'Tried\r\nrestart',
  'Restarted it\r\nthen logged in again',
];

function rulesOutcome(values: CaseFormValues): ScreeningOutcome {
  return { ...screenByRules(values), method: 'rules', model: null };
}

function itemHtml(html: string, id: string): string {
  return new RegExp(`<li data-item="${id}"[^>]*>[\\s\\S]*?</li>`).exec(html)?.[0] ?? '';
}

interface ClientApi {
  assess(text: string, minChars: number, minWords: number, filler: string[]): DetailAssessment;
  statusText(a: DetailAssessment, minChars: number, minWords: number): string;
  progressText(done: number, required: number): string;
  FLAGGED_STATUS: string;
}

/** Runs the real browser script in a sandbox (no form on the page) and returns its checks. */
function loadClient(): ClientApi {
  const src = readFileSync(
    join(process.cwd(), 'src/modules/cases/views/case-form.client.js'),
    'utf8',
  );
  const context = {
    window: {} as { TriagoChecklist?: ClientApi },
    document: { querySelector: () => null, getElementById: () => null },
  };
  vm.runInNewContext(src, context);
  if (!context.window.TriagoChecklist) throw new Error('client script did not expose its checks');
  return context.window.TriagoChecklist;
}

describe('checklist thresholds: one source of truth', () => {
  it('the rendered form carries the server thresholds and filler answers as data', () => {
    const html = renderCaseForm({ csrfToken: 't', values: empty });
    for (const field of CASE_FIELDS) {
      expect(html).toMatch(
        new RegExp(`<textarea id="${field}"[^>]*data-min-chars="${MIN_CHARS[field]}"`),
      );
    }
    expect(html).toContain(`data-min-words="${MIN_WORDS}"`);
    const filler = /data-filler="([^"]*)"/.exec(html)?.[1] ?? '';
    // Escaped for the attribute, and the same list once unescaped.
    expect(filler).toContain('&quot;');
    expect(JSON.parse(filler.replace(/&quot;/g, '"').replace(/&#39;/g, "'"))).toEqual([
      ...FILLER_ANSWERS,
    ]);
  });

  it('the client script holds no copy of the thresholds', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/modules/cases/views/case-form.client.js'),
      'utf8',
    );
    expect(src).toContain("getAttribute('data-min-chars')");
    expect(src).toContain("getAttribute('data-min-words')");
    expect(src).toContain("getAttribute('data-filler')");
    expect(src).not.toMatch(/'see above'|'dont know'/);
  });

  it('assessDetail is exactly the rule isSubstantial applies', () => {
    for (const text of SAMPLES) {
      for (const min of [0, 10, 20]) {
        expect(assessDetail(text, min).state === 'ok', JSON.stringify([text, min])).toBe(
          isSubstantial(text, min),
        );
      }
    }
    expect(assessDetail('printer broken', 20)).toEqual({ state: 'short', chars: 14, words: 2 });
    expect(assessDetail('N/A!!!!!!!!!!!!!!!!!!!!', 20).state).toBe('filler');
    expect(assessDetail('twowordsonly reallylongwordshere', 20)).toEqual({
      state: 'few_words',
      chars: 32,
      words: 2,
    });
  });
});

describe('checklist items match the server screening', () => {
  it('an item is ready exactly when the rules would not flag it', () => {
    for (const a of SAMPLES) {
      for (const b of SAMPLES) {
        const values = { problem: a, recent_events: b, what_was_tried: a };
        const missing = screenByRules(values).missing;
        for (const item of buildChecklist(values, false).filter((i) => i.required)) {
          expect(item.done, JSON.stringify([item.id, values])).toBe(
            !missing.includes(item.id as (typeof SCREENING_ITEMS)[number]),
          );
        }
      }
    }
  });

  it('a thin case no longer shows every box ticked', () => {
    const items = buildChecklist(THIN, false);
    expect(progressText(items)).toBe('0 of 3 required details ready');
    const html = renderCaseForm({ csrfToken: 't', values: THIN });
    expect(html).toContain('0 of 3 required details ready');
    expect(html).not.toContain('3 of 3');
  });

  it('says how far each text item is from enough, in words', () => {
    const items = buildChecklist(
      { problem: 'printer broken', recent_events: '', what_was_tried: 'n/a!!!!!!!!!' },
      false,
    );
    const status = Object.fromEntries(items.map((i) => [i.id, i.status]));
    expect(status.problem).toBe(`Needs a bit more detail (14 of ${MIN_CHARS.problem} characters)`);
    expect(status.recent_events).toBe(
      `Not filled in yet (at least ${MIN_CHARS.recent_events} characters)`,
    );
    expect(status.what_was_tried).toBe('Reads as "no answer": please describe it');
    expect(status.screenshot).toBe('Not added (you can submit without it)');
    expect(detailStatus({ state: 'few_words', chars: 30, words: 2 }, 20)).toBe(
      `Needs a few more words (2 of ${MIN_WORDS} words)`,
    );
    expect(buildChecklist(GOOD, false)[0]!.status).toBe('Enough detail');
  });

  it('shows the status as visible text, not only a tick or a colour', () => {
    const html = renderCaseForm({
      csrfToken: 't',
      values: { ...empty, problem: 'printer broken' },
    });
    expect(itemHtml(html, 'problem')).toContain(
      '<span class="item-status">Needs a bit more detail (14 of 20 characters)</span>',
    );
    expect(html).toContain('aria-live="polite"');
  });

  it('labels the screenshot as recommended, apart from the required items', () => {
    const html = renderCaseForm({ csrfToken: 't', values: empty });
    expect(html).toContain('<label for="screenshot">Screenshot (recommended)</label>');
    expect(html).toContain('<p class="optional-title">Recommended</p>');
    expect(itemHtml(html, 'screenshot')).toContain('Screenshot (recommended)');
    expect(html).not.toContain('(optional)');
  });
});

describe('after a blocked submit', () => {
  it('marks, in text, exactly the items the server found thin', () => {
    const values = { ...GOOD, recent_events: 'moved', what_was_tried: 'none' };
    const outcome = rulesOutcome(values);
    const check = validateCase(values, undefined, outcome);
    const html = renderCaseForm({
      csrfToken: 't',
      values,
      errors: check.errors,
      ...(check.summary ? { summary: check.summary } : {}),
    });
    expect(outcome.missing).toEqual(['recent_events', 'what_was_tried']);
    for (const id of CASE_FIELDS) {
      const li = itemHtml(html, id);
      const flagged = outcome.missing.includes(id);
      expect(li.includes(FLAG_TEXT), id).toBe(flagged);
      expect(li.includes('data-flagged="true"'), id).toBe(flagged);
    }
    expect(itemHtml(html, 'recent_events')).toContain(
      `Needs a bit more detail (5 of ${MIN_CHARS.recent_events} characters)`,
    );
    expect(html).toContain('1 of 3 required details ready');
  });

  it('an item the model flagged stays not ready even though the rules pass', () => {
    // The model can block a field the rules accept (it is merged on top of the rules).
    const outcome: ScreeningOutcome = {
      complete: false,
      missing: ['problem'],
      follow_up_questions: ['Which printer model, and what does its display say?'],
      method: 'llm',
      model: 'test',
    };
    const check = validateCase(GOOD, undefined, outcome);
    const html = renderCaseForm({ csrfToken: 't', values: GOOD, errors: check.errors });
    const li = itemHtml(html, 'problem');
    expect(li).toContain(FLAG_TEXT);
    expect(li).toContain('class="state-flagged flagged"');
    expect(li).toContain(FLAGGED_STATUS);
    expect(html).toContain('2 of 3 required details ready');
  });

  it('a good case is not flagged anywhere', () => {
    const check = validateCase(GOOD, undefined, rulesOutcome(GOOD));
    expect(check.errors).toEqual({});
    const html = renderCaseForm({ csrfToken: 't', values: GOOD, errors: check.errors });
    expect(html).not.toContain(FLAG_TEXT);
    expect(html).toContain('3 of 3 required details ready');
  });
});

describe('the browser script applies the same checks (parity)', () => {
  const client = loadClient();

  it('assess() matches assessDetail() and the status text matches, for every sample', () => {
    for (const text of SAMPLES) {
      for (const min of Object.values(MIN_CHARS)) {
        const server = assessDetail(text, min);
        const browser = JSON.parse(
          JSON.stringify(client.assess(text, min, MIN_WORDS, [...FILLER_ANSWERS])),
        ) as DetailAssessment;
        expect(browser, JSON.stringify([text, min])).toEqual(server);
        expect(client.statusText(browser, min, MIN_WORDS)).toBe(detailStatus(server, min));
      }
    }
  });

  it('uses the same flagged and progress wording', () => {
    expect(client.FLAGGED_STATUS).toBe(FLAGGED_STATUS);
    const items = buildChecklist({ ...empty, problem: GOOD.problem }, true);
    expect(client.progressText(1, 3)).toBe(progressText(items));
  });
});
