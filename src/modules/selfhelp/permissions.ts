import { definePermissions } from '../../permissions/index.js';

/**
 * Permissions owned by the selfhelp module. Names and grants copy docs/SCHEMA.md
 * "Roles and permissions" exactly (a test in tests/permissions checks this).
 * Level 1 only: Level 2 and admin have no use for self-help steps and never get them.
 */
export const permissions = definePermissions([
  {
    key: 'selfhelp:use',
    description: 'Ask for self-help steps and say whether they worked',
    grantedTo: ['level1'],
  },
]);
