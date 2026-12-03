/**
 * Task 0.5: synthetic resolved cases for the retrieval corpus (DRAFT: a person must correct them).
 * Shape matches the `documents` table in docs/SCHEMA.md (source = 'seed', synthetic = true).
 * `body` = problem, recent events, what was tried. `resolution` = what fixed it.
 * Task 4.2: `loadSeedCases` inserts them. Run directly (`tsx src/db/seeds/rag.ts`) to load them.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnvFile } from '../../config/load-env.js';
import { logger } from '../../config/logger.js';

export interface SeedCase {
  title: string;
  body: string;
  resolution: string;
}

export const seedCases: readonly SeedCase[] = [
  {
    title: 'Outlook navigation pane missing after update',
    body:
      'Problem: The folder list on the left of Outlook has disappeared. Only the mail list and reading pane show. ' +
      'Recent events: A Windows and Office update installed overnight. ' +
      'Tried: Restarted Outlook and the PC, with no change.',
    resolution:
      'View > Folder Pane > Normal. If that is greyed out, close Outlook and run `outlook.exe /resetnavpane`.',
  },
  {
    title: 'Shared mailbox missing from Outlook navigation pane',
    body:
      'Problem: The shared mailbox no longer appears in the Outlook folder list. ' +
      "Recent events: The user's mailbox was moved to a new Exchange server. " +
      'Tried: Removing and re-adding the shared mailbox, with no change.',
    resolution:
      'Run `outlook.exe /resetnavpane` to rebuild the corrupted navigation pane settings file (Outlook.xml) on startup, then re-add the shared mailbox.',
  },
  {
    title: 'Outlook opens with a temporary profile error',
    body:
      'Problem: Outlook shows "Cannot start Microsoft Outlook" and opens a blank profile. ' +
      'Recent events: The laptop shut down from low battery while Outlook was open. ' +
      'Tried: Reopening Outlook, with no change.',
    resolution:
      'Control Panel > Mail > Show Profiles. Create a new profile, set it as the default, and let the OST resync.',
  },
  {
    title: 'Windows signs in with a temporary profile',
    body:
      'Problem: After login the desktop, documents and settings are gone, and a banner says "We can\'t sign in to your account" and the user has a temporary profile. ' +
      'Recent events: A forced restart during a Windows update. ' +
      'Tried: Rebooting several times.',
    resolution:
      'In the registry open HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList and find the user SID. If a duplicate ends in .bak, rename it to the original. Set State to 0 and RefCount to 0, then reboot.',
  },
  {
    title: 'Slow login and profile resets on shared PC',
    body:
      'Problem: Each login takes over 5 minutes and Outlook asks for account setup every time. ' +
      "Recent events: The user's roaming profile was moved to a new file share. " +
      'Tried: Clearing the browser cache, with no change.',
    resolution:
      "Share permissions were wrong. Restore the user's Full Control on their profile folder and delete the stale local profile copy.",
  },
  {
    title: 'Outlook search and navigation pane unresponsive after Windows upgrade',
    body:
      'Problem: The Outlook search box returns no results and the folder tree is unresponsive. ' +
      'Recent events: An in-place upgrade to a newer Windows 11 build. ' +
      'Tried: Repairing Office, with no change.',
    resolution:
      'Rebuild the Windows Search index (Indexing Options > Advanced > Rebuild), then restart Outlook.',
  },
  {
    title: 'Edge keeps signing out and will not save passwords or sync',
    body:
      'Problem: Edge asks the user to sign in again every time it opens, and saved passwords and favourites no longer sync. ' +
      'Recent events: The user changed their work account password two days ago. ' +
      'Tried: Signing in again, with no change.',
    resolution:
      'Edge > Settings > Profiles > Sign out, then close Edge. Remove the old work account under Settings > Accounts > Access work or school and add it again. Sign back in to Edge and turn sync on.',
  },
  {
    title: 'Edge opens blank pages or crashes on start after an update',
    body:
      'Problem: Edge opens to a white window or closes straight away. Other browsers work. ' +
      'Recent events: Edge updated automatically last night. ' +
      'Tried: Restarting the PC and clearing the browser cache, with no change.',
    resolution:
      'Start Edge with `msedge.exe --disable-extensions` to confirm an extension is the cause, then remove the faulty extension. If that does not help, Settings > Reset settings, or repair Edge from Settings > Apps > Installed apps.',
  },
  {
    title: 'OneNote notebook will not sync and shows a red exclamation mark',
    body:
      'Problem: The notebook shows a red exclamation mark and the message that changes are not syncing. ' +
      'Recent events: The notebook was moved to a new SharePoint document library. ' +
      'Tried: Closing and reopening OneNote, with no change.',
    resolution:
      'Open the notebook from its new SharePoint location (File > Open) and close the old link under File > Info > Settings. Then right-click the notebook and choose Sync This Notebook Now.',
  },
  {
    title: 'OneNote cannot open notebook: cache file corrupted',
    body:
      'Problem: OneNote shows "We could not open your notebook" or pages appear empty. ' +
      'Recent events: The laptop lost power while OneNote was open. ' +
      'Tried: Rebooting and opening the notebook from the browser, which works.',
    resolution:
      'Close OneNote, then rename the local OneNote cache folder at `%localappdata%\\Microsoft\\OneNote\\16.0\\cache`. Reopen OneNote so it rebuilds the cache and redownloads the notebook from the server. Check first that all changes have synced in OneNote on the web.',
  },
];

/** Serialises seed runs so two at once cannot both insert the same case. */
const LOCK_ID = 727276;

export interface LoadResult {
  inserted: number;
  updated: number;
}

/**
 * Loads the seed cases into `documents` (source 'seed', synthetic true). Idempotent: the key is
 * the title among source='seed' rows, so a second run inserts nothing and an edited seed case
 * is updated in place. Ids stay the same, so suggestions that cite a seed document keep working.
 * Rows from real resolved cases (source 'case') are never touched.
 * `db` must be a single connection (not a Pool) because the load is one transaction.
 */
export async function loadSeedCases(
  db: pg.ClientBase,
  cases: readonly SeedCase[] = seedCases,
): Promise<LoadResult> {
  const titles = cases.map((c) => c.title);
  if (new Set(titles).size !== titles.length) throw new Error('Seed case titles must be unique');

  const result: LoadResult = { inserted: 0, updated: 0 };
  await db.query('BEGIN');
  try {
    await db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
    for (const c of cases) {
      const upd = await db.query(
        `UPDATE documents SET body = $2, resolution = $3
          WHERE source = 'seed' AND title = $1 AND (body <> $2 OR resolution <> $3)`,
        [c.title, c.body, c.resolution],
      );
      if ((upd.rowCount ?? 0) > 0) {
        result.updated += 1;
        continue;
      }
      const ins = await db.query(
        `INSERT INTO documents (source, synthetic, title, body, resolution)
         SELECT 'seed', true, $1, $2, $3
          WHERE NOT EXISTS (SELECT 1 FROM documents WHERE source = 'seed' AND title = $1)`,
        [c.title, c.body, c.resolution],
      );
      result.inserted += ins.rowCount ?? 0;
    }
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

// Run directly: `tsx src/db/seeds/rag.ts`
const samePath = (a: string, b: string): boolean =>
  process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);

if (process.argv[1] && samePath(fileURLToPath(import.meta.url), process.argv[1])) {
  loadEnvFile();
  const url = process.env.DATABASE_URL;
  if (!url) {
    logger.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const client = new pg.Client({ connectionString: url });
  client
    .connect()
    .then(() => loadSeedCases(client))
    .then((r) => logger.info('seed cases loaded', { ...r }))
    .catch((err: unknown) => {
      logger.error('seed failed', { error: err instanceof Error ? err.message : String(err) });
      process.exitCode = 1;
    })
    .finally(() => client.end().catch(() => undefined));
}
