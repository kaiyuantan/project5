# Triago: live demo script (5 to 7 minutes)

Copy-paste sample inputs for every step (Level 1 cases, Level 2 notes and ratings, expected results): [`DEMO-INPUTS.md`](DEMO-INPUTS.md).

This script was rehearsed click by click against the app on `main` (see the status box below for what is and is not in it). Page titles, button labels and URLs are the ones the app shows. Re-rehearse after any merge that changes a screen.

> **Status of the build, say it out loud if asked.**
> Working: Level 1 intake with screening, Level 2 case list and triage, suggestions with citations, admin dashboard.
> **In progress:** the suggestion panel is not yet embedded in the Level 2 case page (it is reached at its own URL, step 7), and the thumbs up/down ratings are not merged. When those merge, update steps 7 and 8.

## Before you go on stage (setup checklist)

Do this 30 minutes ahead, then once more 5 minutes before.

1. **Fresh database.** Use a database you only demo from (not your test database). Drop and recreate it, or start from a new one:

   ```powershell
   $env:PGPASSWORD = "postgres"
   & "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -h localhost -d postgres -c "drop database if exists triago_demo" -c "create database triago_demo"
   & "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -h localhost -d triago_demo -c "create extension if not exists pgcrypto; create extension if not exists citext;"
   ```

2. **`.env`** points `DATABASE_URL` at `triago_demo`, sets a `SESSION_SECRET`, sets all six `SEED_*` variables (passwords of 12 or more characters, written on your own private note, not on a slide), keeps `LOG_LEVEL` lowercase, and sets `PORT` to a free port. Examples below use 3000.
3. **Migrate and seed:**

   ```bash
   npm run migrate
   npm run seed
   npx tsx src/db/seeds/rag.ts      # loads the 10 sample resolved cases for suggestions
   npm run build && npm start       # or npm run dev
   ```

   Check <http://localhost:3000/health> shows `{"status":"ok"}`.

4. **Accounts.** Three browser profiles or three private windows, one per account, so you never type a password on stage: Level 1 (`SEED_LEVEL1_EMAIL`), Level 2 (`SEED_LEVEL2_EMAIL`), admin (`SEED_ADMIN_EMAIL`). Sign each one in before you start. If your browser offers to save passwords, decline.
5. **Pre-create the demo data** by running this SQL once in `psql -d triago_demo`. It adds one case that belongs to someone else (the admin account), plus a few more so the dashboard has something to count. Copy the id it prints for the first row: that is the "someone else's case" id you will paste in step 5.

   ```sql
   -- Someone else's case (owned by the admin account). Note the id it returns.
   insert into cases (created_by, problem, recent_events, what_was_tried)
   select principal_id,
     'Payroll shared drive is read-only for the Finance team since this morning; saving a file shows "access denied".',
     'The file server was patched last night and the share permissions were reviewed.',
     'Mapped the drive again and signed out and in; the same access denied message appears.'
   from users where email = '<value of SEED_ADMIN_EMAIL>' returning id;

   -- Extra cases for the dashboard: two in progress, one resolved (owned by the Level 1 account).
   insert into cases (created_by, problem, recent_events, what_was_tried, status, resolution, resolved_at, created_at)
   select principal_id, t.p, t.r, t.w, t.s, t.f, case when t.s = 'resolved' then now() end, now() - t.age
   from users,
   (values
     ('Printer on floor 2 shows offline for everyone in the sales team.', 'A new switch was installed over the weekend.', 'Restarted the printer and the print spooler on two PCs.', 'in_progress', null::text, interval '2 days'),
     ('VPN disconnects every few minutes for one remote user on home Wi-Fi.', 'The user changed internet provider last week.', 'Reinstalled the VPN client and switched to a phone hotspot.', 'in_progress', null, interval '1 day'),
     ('A shared mailbox does not appear in Outlook for the Finance team lead.', 'The mailbox was moved to a new server.', 'Removed and re-added the mailbox.', 'resolved', 'Rebuilt the navigation pane with outlook.exe /resetnavpane, then re-added the mailbox.', interval '3 days')
   ) as t(p, r, w, s, f, age)
   where users.email = '<value of SEED_LEVEL1_EMAIL>';
   ```

   Replace the two `<value of ...>` placeholders with the email addresses from your `.env`. Do not paste passwords anywhere.

6. **Rehearse the Outlook case once** (steps 2 to 4) and then delete it, or use a different wording on stage. The Outlook folder-pane case matches several sample past cases, which makes the suggestion step look good. To remove a rehearsal case: `delete from suggestions where case_id = '<id>'; delete from screening_results where case_id = '<id>'; delete from cases where id = '<id>';`.
7. **Open the tabs you need** in the Level 2 window: the case list and, ready for step 7, a blank tab. In the admin window open `/admin/dashboard` (there is no link to it in the menu yet).
8. **Landing page** open in its own window: `site/index.html` (see [`site/README.md`](../site/README.md)). Have the promo video ready from its Demo section as a backup (see the fallback plan).
9. **Network and AI.** The app works with no internet and no `LLM_API_KEY`: screening and suggestions fall back to rules. If the key is set but the network or the model is down, the app logs `llm unavailable, using rules` and carries on, so nothing breaks on stage. Decide before you start which story you tell: "no key set, rules only" is the safest and looks identical on screen apart from the wording of the suggestions (see step 7). If you do use the key, never show `.env` or the terminal on screen.
10. **Silence the notifications** and put the browser at 125% zoom so the back row can read it.

## The flow

Total: about 6 minutes. Times are a guide.

### 1. Set the scene (30 seconds)

Say: "When a case reaches Level 2 it usually arrives with no context. We write to the user, wait, and ask again; some cases take a week to get the full details, and none of it is counted. Triago fixes the start of the case."

Show the landing page hero for a few seconds if you want, then switch to the app.

### 2. Level 1 logs a thin case and is blocked (45 seconds)

In the Level 1 window you land on the page titled **Log a case** (`/cases/new`).

Say: "I am Level 1, and I have a user on the phone who says Outlook is broken."

1. Click **What is the problem?** and type `Outlook is broken`.
2. Click **What happened recently?** and type `Not sure`.
3. Click **What have you tried?** and type `Restarted`.
4. Click **Submit case**.

What you see: the page reloads with a red banner, **Please provide more information. Each item below says what is missing.** Under each box is a specific follow-up question, for example "What exactly is not working, who is affected, and what error message do you see (if any)?"

Say: "The case is blocked, and it tells me exactly what to ask the user. Nothing was logged."

Your typed text is kept in the boxes. The checklist marks each item the server found thin with **Flagged when you submitted** and says how far off it is, for example "Needs a bit more detail (14 of 20 characters)". As you type, it applies the same rules the server uses.

### 3. Level 1 fixes it and submits (45 seconds)

Replace the three answers, either by typing or from a note:

1. **What is the problem?**: `The folder list on the left of Outlook has disappeared for one user in Finance. Only the mail list and reading pane show; no error message is displayed.`
2. **What happened recently?**: `A Windows and Office update installed overnight, and the laptop was restarted this morning.`
3. **What have you tried?**: `Restarted Outlook and the PC twice, and checked the View menu. The folder pane is still missing.`
4. Optional: click **Choose File** under **Screenshot (recommended)** and pick a small PNG. The screenshot is recommended, not required, in the form today (the brief lists it as one of the four details).
5. Click **Submit case**.

What you see: the case page with **Case logged.**, status **New**, and all the details together. A note says Level 1 can read the case but not change its status.

Say: "Once the detail is there, it goes through. The case now has a reference and a time, so it is counted."

### 4. Level 1 sees only their own cases (15 seconds)

Click **My cases** in the menu. Say: "Level 1 sees only the cases they logged." The list shows **My cases**, with the case you just made.

### 5. Level 1 cannot open someone else's case (30 seconds)

Say: "Now the part the team asked about. Another person logged a case. I have its address."

1. In the address bar, paste `http://localhost:3000/cases/<the id from setup step 5>` and press Enter.

What you see: a page titled **404**, "Not found". Say: "A 404, not a 403. Level 1 is not even told the case exists, and the same goes for the screenshot, search and the suggestions."

Optional: paste `/suggestions/<your case id>` and show the **403**. Say: "Suggestions and the dashboard are separate permissions, and Level 1 does not have them."

### 6. Level 2 triages (60 seconds)

Switch to the Level 2 window and click **All cases** (page title **All cases**, `/cases`).

Say: "Level 2 sees every logged case in one place, newest first, and can filter by status."

1. Click **New** in the status filter to show the filter, then **All**.
2. Click the Outlook case.

What you see: the four details together, status **New**, logged by Level 1, assigned to **Nobody yet**, and a **Change status** form.

Say: "I can start triage without going back to the user. Everything I would have asked for is already here."

### 7. Level 2 sees suggestions with citations (60 seconds)

Today the suggestion panel is at its own address. (If the panel has been added to the case page by the time you present, a **Suggested next steps** section sits under the details; use it and skip the new tab.)

1. In the blank tab, open `http://localhost:3000/suggestions/<the Outlook case id>`. The id is the long part of the case page address.
2. You see **Suggested next steps** and "No suggestions yet for this case." Click **Get suggestions**. It takes a second or two and returns you to the case page.
3. Open `http://localhost:3000/suggestions/<the Outlook case id>` again.

What you see: a numbered list of next steps, a list called **Past cases and articles used** with lines starting **Based on:** and the titles of the past cases, and the note **AI-generated: check before use.** with a **Refresh suggestions** button.

Say, in plain words (the RAG explanation, 20 seconds): "Triago keeps a small library of past cases that were solved, with the note of what fixed them. When Level 2 asks, it searches that library for cases that look like this one, and hands the best few to a language model with one instruction: suggest next steps using only these cases, and say which ones you used. We check the citations in code, so the model cannot cite a case that was not found, and if nothing matches well it says so instead of guessing. Those suggestions are a starting point for a person, not an answer."

If you ran with no key (the safe option), the steps are worded "Similar case '...' was fixed by: ..." because they are built straight from the past cases. Say: "With no AI key the app falls back to plain rules over the same search. It always works."

### 8. Level 2 changes the status (30 seconds)

Back on the case page, in **Change status**:

1. Set **Status** to **In progress**.
2. Tick **Assign this case to me**.
3. Click **Save**.

What you see: **Status saved.**, status **In progress**, **Assigned to** shows the Level 2 account.

Say: "When a case is resolved, the form requires a note of what fixed it, and that note becomes a past case the next suggestion can learn from. Next, Level 2 will be able to rate each suggestion as helpful or not, so we can measure whether the suggestions are any good. That part is not built yet."

### 9. Admin dashboard (45 seconds)

Switch to the admin window and open `/admin/dashboard` (page title **Dashboard**, heading **Team dashboard**).

Say: "Because every case is logged, there is finally something to count." Point to, in order:

- **Where the cases stand**: New, In progress, Resolved and the percentage resolved.
- **Pace and backlog**: logged in the last 7 days, open and unassigned, oldest open case, and median time to resolve.
- **Passed screening**: "this includes the blocked attempts, so you can see how often cases arrive too thin".
- **Cases logged per day** and **Cases per assignee** (**Show as a table** gives the same numbers as text).

Say: "Counts only. It never shows case text or screenshots. And these numbers come from demo cases we invented, not results."

### 10. The 60-second security story

Say this to camera, without clicking anything:

- "Every route names the permission it needs, and the code checks permissions, never role names. Anything that does not name one is denied. That is why a Level 1 asking for someone else's case, or for the suggestions or the dashboard, gets refused. Roles are just bundles of permissions, so adding a reporting service account later does not change that."
- "Forms are protected against forged requests with a token on every change, and the browser is locked down with a strict content security policy, so a script pasted into a case is shown as text and never runs."
- "Passwords are stored with argon2id, sessions are kept on the server in locked-down cookies, and login attempts are rate limited."
- "Before any case text goes to the language model for suggestions, personal details such as emails, phone numbers, IP addresses and anything that looks like a secret are replaced with placeholders. The model has no tools, it answers in a fixed format, and we treat case text as untrusted data, never as instructions."
- "Be honest about the edges: the screening model does not redact yet, AI routes have no spending cap yet, and there is no audit log yet. Those are next."

### 11. Close (15 seconds)

Say: "Working today: Level 1 intake with a check, Level 2 triage with suggestions from past cases, and the admin dashboard. Coming next: the suggestion panel on the case page, ratings, and the test from the brief. Triago: log it once, triage it fast."

## Likely questions, with honest answers

**Did this actually save time?**
We do not know yet. The brief's metric is minutes saved on back and forth, and the target is not set. The riskiest bet in the brief is that enough context captured at intake shrinks the back and forth. The test is three people given the same case, passing if the average is under 3 emails. That test has not been run (task 7.4). The impact numbers on the landing page are targets and invented demo data, not results.

**What is measured and what is a target?**
Measured today: counts the app records itself (cases logged, status, who holds them, how often screening blocks a case, time to resolve). Targets: anything about time saved or fewer emails. We have no baseline for how many cases the team handles or how long the back and forth takes.

**How good are the suggestions?**
Unknown until ratings exist. The corpus is 10 sample resolved cases we wrote for the demo, so they only suit topics like Outlook and profiles. Real quality needs the team's real resolved cases. The rating feature, and a set of golden cases to score the model against, are planned but not built.

**Is the screenshot required?**
The brief lists four details, but in the app today the screenshot is recommended (not required) and three details are required. Making it required is a one-line decision we have not taken.

**What does "too thin" mean?**
Rules: each answer needs a minimum length (20 characters for the problem, 10 for the other two), at least three words, and it must not be a non-answer such as "n/a" or "not sure". If a language model key is set, the model also reads the case, and the rules are the fallback.

**Where does case data go? Can it leave the building?**
With no `LLM_API_KEY`, nothing leaves the server. With a key, case text goes to the configured model provider after redaction for suggestions (screening does not redact yet). Retrieval is local Postgres full-text search, not an external embedding service, by decision. The key stays on the server.

**Could someone trick the AI with text in a case?**
Case text and retrieved text are treated as data, the model has no tools and a fixed output format, and invented citations are dropped. Stronger prompt-injection handling and a spending cap are on the list, not done.

**Can Level 1 see suggestions or other people's cases?**
No: they get a 404 for another person's case and a 403 for suggestions and the dashboard. Automated tests cover lists, detail pages, screenshots, suggestions and search.

**Why can the admin not change a case status?**
Admin can read everything and see the dashboard, but changing a status is a separate permission that only Level 2 holds.

**What is not built?**
Audit log writes, user management pages, a link to the dashboard in the menu, the suggestion panel on the case page, ratings and the helpfulness number, spending caps on AI routes, the reporting service account, and embedding search. See `docs/TASKS.md`.

**Does it run in production?**
It runs locally and builds for production, but HTTPS, a Dockerfile, `trust proxy` settings and backups are still to do (task 7.3).

## If something breaks live

- **The AI is slow or errors.** Nothing to do: suggestions fall back to rules by themselves. Say so, and carry on. If a suggestion call hangs, move on to the next step and come back.
- **A page shows an error or the server stops.** Check the terminal out of sight. If `npm start` died, restart it (about 5 seconds); signed-in browsers stay signed in because sessions are in the database. If the database is down, restart Postgres (on Windows, the `postgresql-x64-16` service; on Docker, `npm run db:up`).
- **A login fails.** Do not retry more than a few times: login is rate limited (10 attempts per 15 minutes). Use the already signed-in window for that account.
- **The suggestions page says "No good match" or is empty.** The sample cases may not be loaded. Run `npx tsx src/db/seeds/rag.ts` and click **Refresh suggestions**. Or say that a thin corpus returns "no good match" on purpose, and show that as the honest behaviour.
- **The "someone else's case" URL does not 404.** You pasted the id of a case owned by the Level 1 account. Use the id from setup step 5.
- **Everything is broken.** Switch to the promo video on the landing page (Demo section, `site/media/triago-demo.webm`) and narrate with `site/video/SCRIPT.md`. It shows the same flow with invented data. Then take questions from the Q&A above.
- **Wi-Fi is down.** The app and the landing page need no internet, so nothing changes.
