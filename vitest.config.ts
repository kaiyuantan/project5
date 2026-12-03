import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    environment: 'node',
    // DB tests each use their own schema, but CREATE EXTENSION installs into the first schema on
    // the search_path and dropping that schema drops the extension for every other file.
    // Run files one at a time until the extensions live in public.
    fileParallelism: false,
  },
});
