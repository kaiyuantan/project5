import { definePermissions } from '../../permissions/index.js';

/**
 * Permissions owned by the reports module. Name and grant copy docs/SCHEMA.md
 * "Roles and permissions" exactly (a test in tests/permissions checks this).
 */
export const permissions = definePermissions([
  {
    key: 'report:read',
    description: 'Read aggregate reports (counts only, never case text)',
    grantedTo: ['admin'],
  },
]);
