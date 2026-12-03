import { describe, expect, it } from 'vitest';
import { createScreeningRecorder, screenCase } from '../../src/modules/screening/index.js';
import { isSubstantial, screenByRules } from '../../src/modules/screening/rules.js';

const GOOD = {
  problem: 'Outlook folder pane has disappeared after the update',
  recent_events: 'Windows update installed overnight',
  what_was_tried: 'Restarted Outlook and the PC',
};

describe('2.4 rule-based screening', () => {
  it('passes a detailed case', () => {
    expect(screenByRules(GOOD)).toEqual({ complete: true, missing: [], follow_up_questions: [] });
  });

  it('flags every thin or empty detail, with one follow-up question each', () => {
    const r = screenByRules({ problem: '', recent_events: 'n/a', what_was_tried: 'nothing' });
    expect(r.complete).toBe(false);
    expect(r.missing).toEqual(['problem', 'recent_events', 'what_was_tried']);
    expect(r.follow_up_questions).toHaveLength(3);
    expect(new Set(r.follow_up_questions).size).toBe(3);
  });

  it('treats the screenshot as optional: it is never in missing', () => {
    expect(screenByRules(GOOD).missing).not.toContain('screenshot');
  });

  it('rejects filler, too-short text and one-word answers', () => {
    for (const text of ['', '   ', 'IDK', 'N/A.', "don't know", 'None', 'See above', 'ok']) {
      expect(isSubstantial(text, 1)).toBe(false);
    }
    expect(isSubstantial('Reboot', 3)).toBe(false); // one word
    expect(isSubstantial('it broke today', 20)).toBe(false); // under the minimum length
    expect(isSubstantial('Rebooted the PC twice', 10)).toBe(true);
  });

  it('does not let punctuation or padding fake a detailed answer', () => {
    expect(isSubstantial('..........', 5)).toBe(false);
    expect(isSubstantial('a a a', 3)).toBe(true); // short words still count as words
    expect(screenByRules({ ...GOOD, what_was_tried: '!!! ??? ...' }).missing).toEqual([
      'what_was_tried',
    ]);
  });

  it('screenCase uses the rules for now and says so', async () => {
    expect(await screenCase(GOOD)).toMatchObject({ complete: true, method: 'rules', model: null });
  });
});

describe('2.4 recording a screening attempt', () => {
  it('writes one parameterised screening_results row, with an empty case id when blocked', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const record = createScreeningRecorder(() => ({
      query: async (sql, params = []) => {
        calls.push({ sql, params });
      },
    }));
    const outcome = await screenCase({ problem: 'x', recent_events: 'y', what_was_tried: 'z' });
    await record('user-1', outcome, null);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain('INSERT INTO screening_results');
    expect(calls[0]!.sql).not.toContain('user-1'); // values go in parameters, never the SQL text
    expect(calls[0]!.params[0]).toBeNull();
    expect(calls[0]!.params[1]).toBe('user-1');
    expect(calls[0]!.params[2]).toBe(false);
    expect(JSON.parse(String(calls[0]!.params[3]))).toEqual([
      'problem',
      'recent_events',
      'what_was_tried',
    ]);
    expect(calls[0]!.params[5]).toBe('rules');
    expect(calls[0]!.params[6]).toBeNull();
  });
});
