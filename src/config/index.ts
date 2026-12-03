import { z } from 'zod';

/** An empty value in `.env` (for example `LLM_API_KEY=`) means "not set". */
const optionalString = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.string().min(1).optional(),
);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Case-insensitive: LOG_LEVEL=INFO is a common way to write it.
  LOG_LEVEL: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v),
    z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  ),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.string().url(),
  TEST_DATABASE_URL: optionalString,
  SESSION_SECRET: z.string().min(32, 'must be at least 32 characters'),
  UPLOAD_DIR: z.string().min(1).default('./storage/uploads'),
  LLM_API_KEY: optionalString,
  LLM_MODEL: optionalString,
  EMBEDDING_API_KEY: optionalString,
  EMBEDDING_MODEL: optionalString,
  SEED_ADMIN_EMAIL: optionalString,
  SEED_ADMIN_PASSWORD: optionalString,
});

export type Config = Readonly<z.infer<typeof schema>>;

/**
 * Validates the environment and fails fast with a readable message.
 * Only variable names and reasons are reported, never their values.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid configuration. Check your .env file:\n${problems}`);
  }
  return Object.freeze(result.data);
}

let cached: Config | undefined;

/** The validated configuration, loaded once. */
export function getConfig(): Config {
  cached ??= loadConfig();
  return cached;
}
