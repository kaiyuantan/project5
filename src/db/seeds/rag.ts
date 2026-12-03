/**
 * Task 0.5: synthetic resolved cases for the retrieval corpus (DRAFT: a person must correct them).
 * Shape matches the `documents` table in docs/SCHEMA.md (source = 'seed', synthetic = true).
 * `body` = problem, recent events, what was tried. `resolution` = what fixed it.
 * The loader that inserts these is task 4.2; this file is data only.
 */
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
      "Problem: After login the desktop, documents and settings are gone, and a banner says \"We can't sign in to your account\" and the user has a temporary profile. " +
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
      "Problem: The Outlook search box returns no results and the folder tree is unresponsive. " +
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
