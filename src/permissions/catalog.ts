import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildPolicy, type PermissionDefinition, type Policy } from './policy.js';

const MODULES_DIR = fileURLToPath(new URL('../modules/', import.meta.url));

/**
 * Gathers the `permissions` export of every `src/modules/<name>/permissions.(ts|js)`.
 * Like route registration, nobody edits a central list to add a module's permissions.
 */
export async function loadModulePermissions(
  modulesDir: string = MODULES_DIR,
): Promise<PermissionDefinition[]> {
  const ext = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const names = readdirSync(modulesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const all: PermissionDefinition[] = [];
  for (const name of names) {
    const file = join(modulesDir, name, `permissions.${ext}`);
    if (!existsSync(file)) continue;
    const mod = (await import(pathToFileURL(file).href)) as { permissions?: unknown };
    if (!Array.isArray(mod.permissions)) {
      throw new Error(`Module "${name}": permissions.${ext} must export a "permissions" array`);
    }
    all.push(...(mod.permissions as PermissionDefinition[]));
  }
  return all;
}

let cached: Promise<Policy> | undefined;

/**
 * The app's policy, built once from the module files. If building fails (a malformed or
 * duplicated permission), the error propagates so requests fail closed, and the next call retries.
 */
export function getPolicy(): Promise<Policy> {
  cached ??= loadModulePermissions()
    .then(buildPolicy)
    .catch((err: unknown) => {
      cached = undefined;
      throw err;
    });
  return cached;
}
