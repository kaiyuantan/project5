import type { Policy } from './policy.js';

/**
 * Someone (or, later, something) acting in the app. Deliberately carries no role names:
 * code asks `can(principal, "case:read:all")`, never "is this an admin?".
 */
export interface Principal {
  readonly id: string;
  readonly type: 'user' | 'service';
  readonly displayName: string;
}

/** A row from `principals` plus its role keys from `principal_roles`. */
export interface PrincipalRecord {
  id: string;
  type: string;
  displayName: string;
  /** False when the principal is disabled (`active = false` or `disabled_at` set). */
  active: boolean;
  roles: readonly string[];
}

/**
 * Granted permissions, keyed by the principal object itself. Only `createPrincipal` writes here,
 * so an object built any other way (a hand-made literal, one restored from a session store)
 * holds no permissions at all: it fails closed.
 */
const grants = new WeakMap<Principal, ReadonlySet<string>>();

/**
 * Turns a database record into a principal with its permissions resolved from its roles.
 * Returns null for a disabled principal or an unknown type: there is no such thing as a
 * disabled principal that can still act.
 */
export function createPrincipal(record: PrincipalRecord, policy: Policy): Principal | null {
  if (!record.active) return null;
  if (record.type !== 'user' && record.type !== 'service') return null;
  const principal: Principal = Object.freeze({
    id: record.id,
    type: record.type,
    displayName: record.displayName,
  });
  grants.set(principal, new Set(policy.grantsFor(record.roles)));
  return principal;
}

/**
 * The permission check. Deny by default: no principal, a principal not made by
 * `createPrincipal`, or a permission nobody declared all give `false`.
 * Synchronous and free of I/O.
 */
export function can(principal: Principal | null | undefined, permission: string): boolean {
  if (principal === null || typeof principal !== 'object') return false;
  return grants.get(principal)?.has(permission) ?? false;
}
