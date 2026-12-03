// Safe defaults so tests never need a real .env or touch real services.
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@localhost:5432/triago_test_unused';
process.env.SESSION_SECRET ??= 'test-only-secret-test-only-secret-1234';
// Tests never call a real model, even if a key is set in the developer's shell.
delete process.env.LLM_API_KEY;
