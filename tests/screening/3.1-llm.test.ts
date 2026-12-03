import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createLlmClient,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  LlmUnavailableError,
  llmFromEnv,
  withFallback,
} from '../../src/modules/screening/llm.js';

const KEY = 'sk-test-SECRET-1234567890';
const schema = z.object({ complete: z.boolean(), missing: z.array(z.string()) });
const request = {
  system: 'Screen the case.',
  user: 'case text',
  schema,
  schemaName: 'screening',
};

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(reply: () => Response | Promise<Response>, calls: Call[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return reply();
  }) as typeof fetch;
}

const ok = (content: unknown) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

describe('3.1 LLM client: request', () => {
  it('posts a schema-constrained chat request with no tools, and sends the key only in the header', async () => {
    const calls: Call[] = [];
    const client = createLlmClient({
      apiKey: KEY,
      fetch: fakeFetch(() => ok('{"complete":true,"missing":[]}'), calls),
    });
    const result = await client.structured(request);

    expect(result).toEqual({ data: { complete: true, missing: [] }, model: DEFAULT_MODEL });
    expect(calls[0]!.url).toBe(`${DEFAULT_BASE_URL}/chat/completions`);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${KEY}`);

    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(String(calls[0]!.init.body)).not.toContain(KEY);
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    expect(body.temperature).toBe(0);
    expect(body.reasoning_effort).toBe('low');
    expect(body.messages).toEqual([
      { role: 'system', content: 'Screen the case.' },
      { role: 'user', content: 'case text' },
    ]);
    const format = body.response_format as { type: string; json_schema: { name: string } };
    expect(format.type).toBe('json_schema');
    expect(format.json_schema.name).toBe('screening');
  });

  it('uses a custom base URL (trailing slash trimmed) and model', async () => {
    const calls: Call[] = [];
    const client = createLlmClient({
      apiKey: KEY,
      baseUrl: 'https://gateway.example/v1/',
      model: 'hy4-flash',
      fetch: fakeFetch(() => ok('{"complete":false,"missing":["problem"]}'), calls),
    });
    const result = await client.structured(request);
    expect(calls[0]!.url).toBe('https://gateway.example/v1/chat/completions');
    expect(result.model).toBe('hy4-flash');
  });

  it('accepts JSON wrapped in a code fence', async () => {
    const client = createLlmClient({
      apiKey: KEY,
      fetch: fakeFetch(() => ok('```json\n{"complete":true,"missing":[]}\n```')),
    });
    expect((await client.structured(request)).data.complete).toBe(true);
  });
});

describe('3.1 LLM client: every failure is LlmUnavailableError, and the key never leaks', () => {
  const run = (reply: () => Response | Promise<Response>, timeoutMs?: number) =>
    createLlmClient({
      apiKey: KEY,
      ...(timeoutMs ? { timeoutMs } : {}),
      fetch: fakeFetch(reply),
    }).structured(request);

  const reasonOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      expect(err).toBeInstanceOf(LlmUnavailableError);
      expect((err as Error).message).not.toContain(KEY);
      return (err as LlmUnavailableError).reason;
    }
    return 'no error';
  };

  it('HTTP errors (the body is not echoed)', async () => {
    const reason = await reasonOf(run(() => new Response(`bad key ${KEY}`, { status: 401 })));
    expect(reason).toBe('http');
  });

  it('bad replies: not JSON, empty, wrong shape, too long', async () => {
    expect(await reasonOf(run(() => new Response('<html>', { status: 200 })))).toBe('bad_reply');
    expect(await reasonOf(run(() => ok('')))).toBe('bad_reply');
    expect(await reasonOf(run(() => ok('not json')))).toBe('bad_reply');
    expect(await reasonOf(run(() => ok('{"complete":"yes","missing":[]}')))).toBe('bad_reply');
    expect(
      await reasonOf(run(() => ok('{"complete":true,"missing":[]}' + ' '.repeat(30_000)))),
    ).toBe('bad_reply');
    expect(await reasonOf(run(() => new Response(JSON.stringify({ choices: [] }))))).toBe(
      'bad_reply',
    );
  });

  it('network failures, with the key redacted from the message', async () => {
    const reason = await reasonOf(
      run(() => {
        throw new Error(`connect failed for Bearer ${KEY}`);
      }),
    );
    expect(reason).toBe('network');
  });

  it('timeouts', async () => {
    const client = createLlmClient({
      apiKey: KEY,
      timeoutMs: 20,
      fetch: ((_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        })) as unknown as typeof fetch,
    });
    expect(await reasonOf(client.structured(request))).toBe('timeout');
  });

  it('refuses to build a client without a key', () => {
    expect(() => createLlmClient({ apiKey: '' })).toThrow(LlmUnavailableError);
  });
});

describe('3.1 llmFromEnv', () => {
  it('returns null with no key, so the app runs without one', () => {
    expect(llmFromEnv({})).toBeNull();
    expect(llmFromEnv({ LLM_API_KEY: '   ' })).toBeNull();
  });

  it('reads the key and model from the environment', () => {
    const client = llmFromEnv({ LLM_API_KEY: KEY, LLM_MODEL: 'hy4-flash' });
    expect(client?.model).toBe('hy4-flash');
    expect(llmFromEnv({ LLM_API_KEY: KEY })?.model).toBe(DEFAULT_MODEL);
  });
});

describe('3.1 withFallback', () => {
  const good = createLlmClient({
    apiKey: KEY,
    fetch: fakeFetch(() => ok('{"complete":true,"missing":[]}')),
  });
  const broken = createLlmClient({
    apiKey: KEY,
    fetch: fakeFetch(() => new Response('', { status: 500 })),
  });
  const attempt = (c: Parameters<Parameters<typeof withFallback<z.infer<typeof schema>>>[1]>[0]) =>
    c.structured(request);
  const fallback = () => ({ complete: false, missing: ['rules'] });

  it('uses the LLM when it answers', async () => {
    expect(await withFallback(good, attempt, fallback)).toEqual({
      data: { complete: true, missing: [] },
      method: 'llm',
      model: DEFAULT_MODEL,
    });
  });

  it('falls back to the rules when the LLM fails, and when there is no client', async () => {
    const expected = {
      data: { complete: false, missing: ['rules'] },
      method: 'rules',
      model: null,
    };
    expect(await withFallback(broken, attempt, fallback)).toEqual(expected);
    expect(await withFallback(null, attempt, fallback)).toEqual(expected);
  });
});
