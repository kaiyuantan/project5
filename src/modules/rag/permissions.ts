import { definePermissions } from '../../permissions/index.js';

/**
 * Permissions owned by the rag module. Names and grants copy docs/SCHEMA.md
 * "Roles and permissions" exactly (a test in tests/permissions checks this).
 */
export const permissions = definePermissions([
  {
    key: 'suggestion:read',
    description: 'See suggested next steps and similar cases',
    grantedTo: ['level2', 'admin'],
  },
  {
    key: 'suggestion:rate',
    description: 'Rate a suggestion (thumbs up or down)',
    grantedTo: ['level2'],
  },
]);
