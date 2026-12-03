/**
 * Task 4.6: personal data and secrets are removed from text before it is sent to an LLM
 * (src/modules/rag/redact.ts). Pure function, no database.
 */
import { describe, expect, it } from 'vitest';
import {
  createRedactor,
  redactFields,
  redactPersonalData as redact,
  REDACTION_KINDS,
} from '../../src/modules/rag/redact.js';

/** Every value must be gone from the output, and the placeholder must be there. */
function expectRedacted(input: string, removed: string[], placeholder: RegExp): string {
  const out = redact(input);
  for (const value of removed) expect([value, out.includes(value)]).toEqual([value, false]);
  expect(out).toMatch(placeholder);
  return out;
}

describe('4.6 redaction: what is removed', () => {
  it('emails, case-insensitively the same placeholder', () => {
    const out = redact('Mail Jane.Doe@Example.com, cc jane.doe@example.com and ops+it@corp.co.uk.');
    expect(out).toBe('Mail [EMAIL_1], cc [EMAIL_1] and [EMAIL_2].');
  });

  it.each([
    ['+44 20 7946 0958'],
    ['+1 (555) 123-4567'],
    ['+4915123456789'],
    ['(555) 123-4567'],
    ['555-123-4567'],
    ['555.123.4567'],
    ['555 123 4567'],
    ['020 7946 0958'],
    ['07700 900123'],
    ['07700900123'],
  ])('phone number %s', (phone) => {
    expect(redact(`Call me on ${phone} today`)).toBe('Call me on [PHONE_1] today');
  });

  it('the same phone number written two ways gets one placeholder', () => {
    expect(redact('555-123-4567 or 555.123.4567')).toBe('[PHONE_1] or [PHONE_1]');
  });

  it.each([
    ['192.168.1.10', 'Host [IP_1] is down'],
    ['10.0.0.1:3389', 'Host [IP_1]:3389 is down'],
    ['2001:db8::8a2e:370:7334', 'Host [IP_1] is down'],
    ['fe80::1%eth0', 'Host [IP_1]%eth0 is down'],
    ['::1', 'Host [IP_1] is down'],
  ])('IP address %s', (ip, expected) => {
    expect(redact(`Host ${ip} is down`)).toBe(expected);
  });

  it('MAC addresses', () => {
    expect(redact('NIC 00:1A:2B:3C:4D:5E and 00-1a-2b-3c-4d-5e')).toBe('NIC [MAC_1] and [MAC_1]');
  });

  it('card numbers (Luhn-valid) in any grouping, even right after a word or a dash', () => {
    const out = expectRedacted(
      'Visa 4111 1111 1111 1111, 4111-1111-1111-1111, Discover 6011 0009 9013 9424, card-5555555555554444, ID5105105105105100',
      ['4111', '1111', '6011', '9424', '5555555555554444', '5105105105105100'],
      /\[CARD_1\]/,
    );
    expect(out).toBe('Visa [CARD_1], [CARD_1], Discover [CARD_2], card-[CARD_3], ID[CARD_4]');
  });

  it('other long digit runs: ids, account numbers, social security numbers', () => {
    expect(redact('Employee 987654321, SSN 123-45-6789, account 12 3456 7890 12')).toBe(
      'Employee [NUMBER_1], SSN [NUMBER_2], account [NUMBER_3]',
    );
    // 16 digits that fail Luhn are a number, not a card.
    expect(redact('ref 4111111111111112')).toBe('ref [NUMBER_1]');
  });

  it('passwords and keys written as label: value (the label stays)', () => {
    expect(redact('password: hunter2, PIN=4821; api_key = "abc 123"; Client Secret: x9!')).toBe(
      'password: [SECRET_1], PIN=[SECRET_2]; api_key = [SECRET_3]; Client Secret: [SECRET_4]',
    );
  });

  it('a key matched by its format and by its label is replaced once, punctuation kept once', () => {
    const key = 'sk-demo-FAKE000000000000000000';
    const cases: [string, string][] = [
      [`api_key=${key}`, 'api_key=[SECRET_1]'],
      [`[api_key=${key}]`, '[api_key=[SECRET_1]]'],
      [`(api_key=${key})`, '(api_key=[SECRET_1])'],
      [`"api_key=${key}".`, '"api_key=[SECRET_1]".'],
      [`api_key=${key}.`, 'api_key=[SECRET_1].'],
      [`api_key: "${key}",`, 'api_key: "[SECRET_1]",'],
      ['token=ghp_abcdefghijklmnopqrstuvwx,', 'token=[SECRET_1],'],
    ];
    for (const [input, expected] of cases) {
      const out = redact(input);
      expect([input, out]).toEqual([input, expected]);
      expect(out).not.toContain(']]]');
      expect(out).not.toContain('FAKE');
    }
    // The same key twice gets the same placeholder, and the count is one value.
    const r = createRedactor();
    expect(r.redact(`api_key=${key} and again [api_key=${key}]`)).toBe(
      'api_key=[SECRET_1] and again [api_key=[SECRET_1]]',
    );
    expect(r.counts().SECRET).toBe(1);
  });

  it('brackets and quotes around a plain password assignment keep exactly one copy', () => {
    expect(redact('[password=hunter2]')).toBe('[password=[SECRET_1]]');
    expect(redact('(password: hunter2).')).toBe('(password: [SECRET_1]).');
    expect(redact('"token=abc123xyz789"')).toBe('"token=[SECRET_1]"');
  });

  it('a placeholder-shaped value is not re-redacted, but a real value next to it still is', () => {
    expect(redact('password=[SECRET_1]')).toBe('password=[SECRET_1]');
    const out = redact('password=[EMAIL_1]hunter2');
    expect(out).not.toContain('hunter2');
  });

  it('passwords written in a sentence, when the value looks like a password', () => {
    expect(redact('My password is Summer2024! and my pin was 4821.')).toBe(
      'My password is [SECRET_1] and my pin was [SECRET_2].',
    );
  });

  it('credentials in URLs (scheme and host stay)', () => {
    expect(redact('postgres://admin:s3cr3t@db.example.com:5432/app')).toBe(
      'postgres://[SECRET_1]@db.example.com:5432/app',
    );
    expect(redact('https://bob:pa55@intranet.local/x')).toBe('https://[SECRET_1]@intranet.local/x');
  });

  it('Authorization header values', () => {
    expect(redact('Authorization: Bearer abc.def-ghi_jkl')).toBe(
      'Authorization: Bearer [SECRET_1]',
    );
    expect(redact('Authorization: Basic YWRtaW46cGFzc3dvcmQ=')).toBe(
      'Authorization: Basic [SECRET_1]',
    );
  });

  it.each([
    [
      'JWT',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    ],
    ['OpenAI-style key', 'sk-proj-abcdefghijklmnopqrstuvwx'],
    ['Anthropic-style key', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz'],
    ['Stripe live key', 'sk_live_abcdefghijklmnop1234'],
    ['GitHub token', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['GitHub fine-grained token', 'github_pat_11ABCDEFG0abcdefghijklmnop'],
    ['GitLab token', 'glpat-abcdefghijklmnopqrst'],
    ['Slack token', 'xoxb-123456789012-abcdefghijkl'],
    ['AWS access key id', 'AKIAIOSFODNN7EXAMPLE'],
    ['Google API key', 'AIzaSyA1234567890abcdefghijklmnopqrstuv'],
    ['Windows product key', 'VK7JG-NPHTM-C97JM-9MPGT-3V66T'],
    ['long random token', 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z'],
    ['long hex secret', 'd41d8cd98f00b204e9800998ecf8427e'],
  ])('%s', (_name, token) => {
    expect(redact(`value ${token} end`)).toBe('value [SECRET_1] end');
  });

  it('private key blocks, including a truncated paste', () => {
    const key =
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----';
    expect(redact(`before\n${key}\nafter`)).toBe('before\n[SECRET_1]\nafter');
    expect(redact('see -----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk')).toBe(
      'see [SECRET_1]',
    );
  });

  it('a realistic case: nothing personal survives, the technical detail does', () => {
    const problem =
      'Outlook on LAPTOP-42 shows error 0x80070005 since KB5034441 (version 16.0.17328.20142). ' +
      'User jane.doe@corp.example (ext +44 20 7946 0958) on 10.20.30.40 cannot sign in; ' +
      'she says her password is Winter2025! and her badge number is 004417728193.';
    const out = redact(problem);
    for (const leaked of ['jane.doe', '7946', '10.20.30.40', 'Winter2025', '004417728193']) {
      expect([leaked, out.includes(leaked)]).toEqual([leaked, false]);
    }
    for (const kept of ['LAPTOP-42', '0x80070005', 'KB5034441', '16.0.17328.20142']) {
      expect([kept, out.includes(kept)]).toEqual([kept, true]);
    }
  });
});

describe('4.6 redaction: what is kept', () => {
  it.each([
    ['date', 'Started on 2026-12-03 at 10:30:45.'],
    ['date and time', 'Logged 2026-12-03 10:15 and 03/12/2026.'],
    ['version numbers', 'Build 10.0.19045.3803 and 16.0.17328.20142.'],
    ['hex error codes', 'Error 0x80070005 and 0x800CCC0E.'],
    ['short error codes and KB numbers', 'E42, KB5034441, port 8080, 3 users, 25 minutes.'],
    ['GUIDs', 'Correlation id 8f14e45f-ceea-467f-a0b5-0c3f1c2d1e4a.'],
    [
      'identifiers',
      'Service MicrosoftOfficeClickToRunService2 and SOME_LONG_CONSTANT_NAME_V2_SUFFIX.',
    ],
    ['C++ scope operators', 'Crash in std::vector and Foo::Bar.'],
    ['plain words after "password"', 'The password was reset and the password is expired.'],
    ['words containing a label', 'The spinner spins; tokens expire; passwords rotate.'],
    ['an empty string', ''],
  ])('%s', (_name, text) => {
    expect(redact(text)).toBe(text);
  });
});

describe('4.6 redaction: placeholders and API', () => {
  it('one redactor keeps placeholders stable across texts (one prompt)', () => {
    const r = createRedactor();
    expect(r.redact('from a@b.example')).toBe('from [EMAIL_1]');
    expect(r.redact('to c@d.example, cc A@B.example')).toBe('to [EMAIL_2], cc [EMAIL_1]');
    expect(r.counts()).toEqual({
      ...Object.fromEntries(REDACTION_KINDS.map((k) => [k, 0])),
      EMAIL: 2,
    });
  });

  it('separate redactors do not share state', () => {
    expect(redact('x@y.example')).toBe('[EMAIL_1]');
    expect(redact('z@y.example')).toBe('[EMAIL_1]');
  });

  it('counts() is a copy, so callers cannot disturb numbering', () => {
    const r = createRedactor();
    r.counts().EMAIL = 99;
    expect(r.redact('a@b.example')).toBe('[EMAIL_1]');
  });

  it('redactFields uses one redactor for every field and does not change the input', () => {
    const input = {
      problem: 'jane@corp.example cannot print',
      recent_events: 'jane@corp.example changed desks, new phone 555-123-4567',
      what_was_tried: 42 as unknown,
    };
    const copy = { ...input };
    expect(redactFields(input)).toEqual({
      problem: '[EMAIL_1] cannot print',
      recent_events: '[EMAIL_1] changed desks, new phone [PHONE_1]',
      what_was_tried: '',
    });
    expect(input).toEqual(copy);
  });

  it('non-string input becomes an empty string', () => {
    for (const bad of [undefined, null, 42, {}, ['a@b.example']]) expect(redact(bad)).toBe('');
  });

  it('never returns a value it removed, even when the text imitates a placeholder', () => {
    const out = redact('[EMAIL_1] is not me, I am real@person.example');
    expect(out).toBe('[EMAIL_1] is not me, I am [EMAIL_1]');
    expect(out).not.toContain('real@person.example');
  });

  it('is fast on large hostile input (no catastrophic backtracking)', () => {
    const hostile = [
      'a'.repeat(50_000) + '@',
      'a.'.repeat(25_000),
      '1 '.repeat(25_000) + 'x',
      '1-'.repeat(25_000),
      ':'.repeat(50_000),
      'a:'.repeat(25_000),
      '+1'.repeat(25_000),
      'password: '.repeat(5_000),
      '-----BEGIN RSA PRIVATE KEY-----'.repeat(2_000),
      'aB3'.repeat(20_000),
      '0'.repeat(50_000),
    ];
    for (const text of hostile) {
      const started = performance.now();
      redact(text);
      const ms = performance.now() - started;
      expect([text.slice(0, 20), ms < 1000]).toEqual([text.slice(0, 20), true]);
    }
  });
});
