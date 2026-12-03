/**
 * Task 3.1: the one LLM interface. Everything that calls a model goes through `LlmClient`.
 *
 * - OpenAI-compatible chat completions (the gateway chosen in task 0.1, docs/PLAN.md).
 * - Structured output only: the caller gives a zod schema, the model must answer in that shape,
 *   and the reply is validated before anyone uses it. The model gets no tools.
 * - The API key lives on the server only. It is read from the environment, sent in the
 *   Authorization header, and never logged, put in an error message or returned to a page.
 * - No key, a timeout, a bad reply or an HTTP error all end the same way: `LlmUnavailableError`.
 *   Use `withFallback` so the app keeps working on the rule-based path (CLAUDE.md).
 *
 * Case text is untrusted. This file only carries messages; 3.2 builds the prompt and treats case
 * text as data (3.3 adds the injection guard and the spending cap).
 */
import { z } from 'zod';
import { logger } from '../../config/logger.js';

export const DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
export const DEFAULT_MODEL = 'deepseek-v4.1-flash';
export const DEFAULT_TIMEOUT_MS = 20_000;
/** A reply bigger than this is refused, so a runaway model cannot fill memory. */
const MAX_REPLY_CHARS = 20_000;

/** Any reason the model could not give a usable answer. Message never contains the key. */
export class LlmUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: 'no_key' | 'timeout' | 'http' | 'network' | 'bad_reply',
  ) {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

export interface StructuredRequest<T> {
  /** Fixed instructions written by us. Never put case text here. */
  system: string;
  /** The untrusted text (case details, retrieved text), already framed as data by the caller. */
  user: string;
  /** The reply must parse as this. Also sent to the model as its JSON schema. */
  schema: z.ZodType<T>;
  /** Short name for the schema, letters and underscores only. */
  schemaName: string;
  maxTokens?: number;
}

export interface LlmResult<T> {
  data: T;
  model: string;
}

export interface LlmClient {
  readonly model: string;
  structured<T>(request: StructuredRequest<T>): Promise<LlmResult<T>>;
}

export interface LlmOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  /** Swappable so tests never touch the network. */
  fetch?: typeof fetch;
}

/** Removes the key (and anything shaped like a bearer token) from text before it is shown. */
function redact(text: string, apiKey: string): string {
  let out = apiKey ? text.split(apiKey).join('[redacted]') : text;
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  return out.slice(0, 300);
}

/** Some models wrap JSON in a code fence even when told not to. */
function stripFence(text: string): string {
  const match = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(text);
  return match?.[1] ?? text;
}

export function createLlmClient(options: LlmOptions): LlmClient {
  const apiKey = options.apiKey;
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = options.model ?? DEFAULT_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetch ?? fetch;
  if (!apiKey) throw new LlmUnavailableError('No LLM key is set', 'no_key');

  return {
    model,
    async structured<T>(request: StructuredRequest<T>): Promise<LlmResult<T>> {
      const body = {
        model,
        temperature: 0,
        reasoning_effort: 'low',
        max_tokens: request.maxTokens ?? 800,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
        // The model is given no tools. It can only answer in the schema.
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: request.schemaName,
            strict: true,
            schema: z.toJSONSchema(request.schema),
          },
        },
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (err) {
        const aborted = err instanceof Error && err.name === 'AbortError';
        throw new LlmUnavailableError(
          aborted ? 'The LLM timed out' : `Could not reach the LLM: ${redact(String(err), apiKey)}`,
          aborted ? 'timeout' : 'network',
        );
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        // The body can echo request details, so only the status goes in the message.
        throw new LlmUnavailableError(`The LLM returned HTTP ${response.status}`, 'http');
      }

      let content: unknown;
      try {
        const json = (await response.json()) as {
          choices?: { message?: { content?: unknown } }[];
        };
        content = json.choices?.[0]?.message?.content;
      } catch {
        throw new LlmUnavailableError('The LLM reply was not JSON', 'bad_reply');
      }
      if (typeof content !== 'string' || content.length === 0 || content.length > MAX_REPLY_CHARS) {
        throw new LlmUnavailableError('The LLM reply was empty or too long', 'bad_reply');
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(stripFence(content));
      } catch {
        throw new LlmUnavailableError('The LLM reply was not valid JSON', 'bad_reply');
      }
      const checked = request.schema.safeParse(parsed);
      if (!checked.success) {
        throw new LlmUnavailableError('The LLM reply did not match the schema', 'bad_reply');
      }
      return { data: checked.data, model };
    },
  };
}

/**
 * Builds the client from the environment (LLM_API_KEY, LLM_MODEL, LLM_BASE_URL), or returns null
 * when there is no key, so the app runs without one. The base URL is read here because it is not
 * part of the shared config schema.
 */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env): LlmClient | null {
  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey) return null;
  return createLlmClient({
    apiKey,
    ...(env.LLM_BASE_URL?.trim() ? { baseUrl: env.LLM_BASE_URL.trim() } : {}),
    ...(env.LLM_MODEL?.trim() ? { model: env.LLM_MODEL.trim() } : {}),
  });
}

/**
 * Tries the LLM, and on any failure (or no client) runs the rule-based fallback instead.
 * `fallback` is plain code with no network, so this never throws because of the model.
 * Only the reason is logged, never the prompt, the reply or the key.
 */
export async function withFallback<T>(
  llm: LlmClient | null,
  attempt: (client: LlmClient) => Promise<{ data: T; model: string }>,
  fallback: () => T,
): Promise<{ data: T; method: 'llm' | 'rules'; model: string | null }> {
  if (llm) {
    try {
      const result = await attempt(llm);
      return { data: result.data, method: 'llm', model: result.model };
    } catch (err) {
      const reason = err instanceof LlmUnavailableError ? err.reason : 'unexpected';
      logger.warn('llm unavailable, using rules', { reason });
    }
  }
  return { data: fallback(), method: 'rules', model: null };
}
