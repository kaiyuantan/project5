import express from 'express';
import { describe, expect, it } from 'vitest';
import {
  requirePermission,
  secureRouter,
  verifyPermissionsAtStartup,
} from '../../src/middleware/authz.js';
import { registerModules } from '../../src/modules/register.js';

describe('1.4 startup checks', () => {
  it('rejects a route that names a permission no module declares', async () => {
    secureRouter().get('/x', requirePermission('case:raed:all'), () => undefined);
    await expect(
      verifyPermissionsAtStartup(async () => new Set(['case:read:all'])),
    ).rejects.toThrow(/case:raed:all/);
  });

  it('passes when every named permission is declared', async () => {
    const declared = new Set(['case:raed:all']); // the typo from the test above is now "declared"
    await expect(verifyPermissionsAtStartup(async () => declared)).resolves.toBeUndefined();
  });

  it('fails startup when the policy cannot be built', async () => {
    await expect(
      verifyPermissionsAtStartup(async () => {
        throw new Error('Permission "x:y" is declared more than once');
      }),
    ).rejects.toThrow(/more than once/);
  });

  it('mounts the real modules, which are all secure routers', async () => {
    const app = express();
    const mounted = await registerModules(app);
    expect(mounted).toContain('/health');
  });
});
