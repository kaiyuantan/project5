import { createApp } from './app.js';
import { getConfig } from './config/index.js';
import { loadEnvFile } from './config/load-env.js';
import { logger } from './config/logger.js';
import { warmUpPasswordHash } from './auth/password.js';
import { closePool } from './db/client.js';
import { verifyPermissionsAtStartup } from './middleware/authz.js';

loadEnvFile();
const config = getConfig();
const app = await createApp();
await warmUpPasswordHash();
await verifyPermissionsAtStartup(); // refuse to boot on a broken or typo'd permission

const server = app.listen(config.PORT, () => {
  logger.info('server started', { port: config.PORT, env: config.NODE_ENV });
});

function shutdown(signal: string): void {
  logger.info('shutting down', { signal });
  server.close(() => {
    void closePool().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref(); // don't hang forever
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
