import { definePermissions } from '../../permissions/index.js';

/**
 * Permissions owned by the cases module. Names and grants copy docs/SCHEMA.md
 * "Roles and permissions" exactly (a test in tests/permissions checks this).
 */
export const permissions = definePermissions([
  { key: 'case:create', description: 'Submit a new case', grantedTo: ['level1'] },
  {
    key: 'case:read:own',
    description: 'See cases you created, with their screenshots',
    grantedTo: ['level1'],
  },
  {
    key: 'case:read:all',
    description: 'See every case and screenshot',
    grantedTo: ['level2', 'admin'],
  },
  {
    key: 'case:update:status',
    description: 'Change status, add the resolution',
    grantedTo: ['level2'],
  },
]);
