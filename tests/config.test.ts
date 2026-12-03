import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/index.js';

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  SESSION_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it('applies defaults and treats empty optional values as unset', () => {
    const c = loadConfig({ ...valid, LLM_API_KEY: '' });
    expect(c.PORT).toBe(3000);
    expect(c.LLM_API_KEY).toBeUndefined();
  });

  it('accepts LOG_LEVEL in any case and rejects unknown levels', () => {
    expect(loadConfig({ ...valid, LOG_LEVEL: 'INFO' }).LOG_LEVEL).toBe('info');
    expect(loadConfig({ ...valid, LOG_LEVEL: ' Warn ' }).LOG_LEVEL).toBe('warn');
    expect(loadConfig({ ...valid, LOG_LEVEL: '' }).LOG_LEVEL).toBe('info');
    expect(() => loadConfig({ ...valid, LOG_LEVEL: 'loud' })).toThrowError(/LOG_LEVEL/);
  });

  it('rejects a short session secret without revealing it', () => {
    const bad = { ...valid, SESSION_SECRET: 'short-secret' };
    expect(() => loadConfig(bad)).toThrowError(/SESSION_SECRET/);
    try {
      loadConfig(bad);
    } catch (e) {
      expect(String(e)).not.toContain('short-secret');
    }
  });

  it('requires a database url', () => {
    expect(() => loadConfig({ SESSION_SECRET: valid.SESSION_SECRET })).toThrowError(/DATABASE_URL/);
  });
});
