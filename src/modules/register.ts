import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Express, Router } from 'express';
import { logger } from '../config/logger.js';
import { isSecureRouter } from '../middleware/authz.js';

/**
 * What a feature module's `index.ts` exports. Modules register themselves:
 * nobody edits `app.ts` to add one. See docs/OWNERSHIP.md.
 */
export interface ModuleDefinition {
  router: Router;
  /** Defaults to `/<folder name>`. */
  mountPath?: string;
}

/** Mounts every `src/modules/<name>/index.(ts|js)` that exists, in alphabetical order. */
export async function registerModules(app: Express): Promise<string[]> {
  const modulesDir = fileURLToPath(new URL('.', import.meta.url));
  const ext = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const mounted: string[] = [];

  const names = readdirSync(modulesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const name of names) {
    const entry = join(modulesDir, name, `index.${ext}`);
    if (!existsSync(entry)) continue; // folder exists but the module isn't built yet
    const mod = (await import(pathToFileURL(entry).href)) as Partial<ModuleDefinition>;
    if (!mod.router) throw new Error(`Module "${name}" must export a router`);
    if (!isSecureRouter(mod.router)) {
      throw new Error(
        `Module "${name}" must build its router with secureRouter() (src/middleware/authz.ts)`,
      );
    }
    const path = mod.mountPath ?? `/${name}`;
    app.use(path, mod.router);
    mounted.push(path);
    logger.debug('module mounted', { module: name, path });
  }
  return mounted;
}
