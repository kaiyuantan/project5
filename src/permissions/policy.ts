/**
 * Permission definitions and the role-to-permission map built from them.
 *
 * Permissions live in code, one file per module (`src/modules/<module>/permissions.ts`),
 * using the exact names in docs/SCHEMA.md "Roles and permissions". Roles are rows in the
 * `roles` table; these are their keys. Nothing here touches the database or the file system.
 */

/** Role keys from docs/SCHEMA.md (the `roles` table). */
export const ROLE_KEYS = ['level1', 'level2', 'admin'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/** What a module's `permissions.ts` declares for each permission it owns. */
export interface PermissionDefinition {
  /** Exact name from docs/SCHEMA.md, e.g. `case:read:all`. */
  readonly key: string;
  readonly description: string;
  /** Roles that hold this permission. Empty means nobody (yet). */
  readonly grantedTo: readonly RoleKey[];
}

/**
 * Typed helper for module files:
 * `export const permissions = definePermissions([{ key, description, grantedTo }]);`
 * Validation happens when the policy is built, so a bad file fails closed at startup.
 */
export function definePermissions(
  definitions: readonly PermissionDefinition[],
): readonly PermissionDefinition[] {
  return definitions;
}

/** `resource:action` or `resource:action:scope`, lower case. */
export const PERMISSION_KEY_PATTERN = /^[a-z][a-z0-9_]*(?::[a-z][a-z0-9_]*)+$/;

export interface Policy {
  /** Every permission some module declared. */
  readonly declared: ReadonlySet<string>;
  /** Union of the permissions held by these roles. Unknown role keys grant nothing. */
  grantsFor(roles: readonly string[]): ReadonlySet<string>;
}

function isRoleKey(value: unknown): value is RoleKey {
  return typeof value === 'string' && (ROLE_KEYS as readonly string[]).includes(value);
}

/** Builds the role-to-permission map. Throws on anything malformed, so nothing is granted by accident. */
export function buildPolicy(definitions: readonly PermissionDefinition[]): Policy {
  const byRole = new Map<RoleKey, Set<string>>(ROLE_KEYS.map((r) => [r, new Set<string>()]));
  const declared = new Set<string>();

  for (const def of definitions) {
    const key: unknown = def?.key;
    if (typeof key !== 'string' || !PERMISSION_KEY_PATTERN.test(key)) {
      throw new Error(`Invalid permission key: ${JSON.stringify(key)}`);
    }
    if (declared.has(key)) throw new Error(`Permission "${key}" is declared more than once`);
    if (typeof def.description !== 'string' || def.description.trim() === '') {
      throw new Error(`Permission "${key}" needs a description`);
    }
    if (!Array.isArray(def.grantedTo)) {
      throw new Error(`Permission "${key}" needs a grantedTo array`);
    }
    for (const role of def.grantedTo as readonly unknown[]) {
      if (!isRoleKey(role)) {
        throw new Error(`Permission "${key}" is granted to unknown role ${JSON.stringify(role)}`);
      }
      byRole.get(role)!.add(key);
    }
    declared.add(key);
  }

  return {
    declared,
    grantsFor(roles) {
      const granted = new Set<string>();
      for (const role of roles) {
        if (!isRoleKey(role)) continue;
        for (const permission of byRole.get(role)!) granted.add(permission);
      }
      return granted;
    },
  };
}
