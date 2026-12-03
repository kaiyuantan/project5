/**
 * Permissions: the public interface.
 *
 * - Modules declare their permissions in `src/modules/<module>/permissions.ts`:
 *   `export const permissions = definePermissions([{ key: 'case:create', description, grantedTo: ['level1'] }]);`
 *   Names and grants must match docs/SCHEMA.md exactly (a test checks this).
 * - The session middleware (task 1.3) sets `req.principal = await loadPrincipal(principalId)` on
 *   every request. Null means "not signed in" (unknown or disabled principal).
 * - Code checks permissions, never role names: `can(req.principal, 'case:read:all')`.
 * - Routes name their permission with `requirePermission` from `src/middleware/authz.ts`.
 */
export { can, type Principal } from './principal.js';
export { loadPrincipal } from './load.js';
export { definePermissions, type PermissionDefinition, type RoleKey } from './policy.js';
