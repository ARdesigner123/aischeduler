# MQuest AI Scheduler

A web app that replaces the "Daily schedule" Excel sheets. It plans jobs for the Engineering and Maintenance teams, logs client calls taken by the Staff Desk, and tracks delays and rework so the same problems stop repeating.

## What it does

| Area | What you get |
|---|---|
| **Week schedule** | Same layout as the Excel sheet: people down the side, days across. **Drag a job** to another day or person (with Undo). Click a space to add a job. Red outline = someone is double-booked, orange = not enough crew, **OT** = overtime. Each person shows a workload bar for the week; busy days are shaded darker. Type in the highlight box to find a client's jobs. |
| **Jobs** | Each job has: client and site (with a 📍 map link), date and time, who is going, how many people are needed, a **what-to-bring checklist** (tick items as they are packed), a **completion checklist** and a status. **Fill crew with free people** picks people who are free at that time. **WhatsApp crew** sends the job details to the crew. |
| **Add with AI** (top bar, press `/`) | Type a plain sentence like *"Daniel John Bibi Resort World Sentosa 930am. Carry heavy products like gantries the casino basement 1. people needed at least 20"*. A preview shows what was understood while you type. The job gets a short title (*RWS – Carry heavy products (gantries)*), the client and its address, 09:30–12:30, 20 people needed, a bring list, and your full message in the notes. Names not in the Team list get an **＋ Add to team** button. A yellow box lists anything that was guessed (date, end time). |
| **Clients & sites** | Known clients with their short names (RWS, NLB…) and site addresses. When a message mentions one, the job gets the client name and address automatically. RWS and LASALLE come with addresses; add the others by clicking the card. New clients typed into a job are saved here. |
| **Staff Desk calls** | Log a client call (client, product to fix, problem, priority, people needed, hours). Click **✦ Schedule** and the AI finds when the right people are free, picks the crew, writes the bring list and a checklist to prevent rework, and books the job. |
| **Delays & rework** | Report a delay on any job (for example "maintenance not done properly", missing tools, no manpower, site not ready). The AI writes a recovery plan: a follow-up visit with a free crew, other jobs affected, what to fix now, and how to prevent it next time. Charts show the main causes by reason, crew member and client. |
| **Dashboard** | Today's timeline (tick ✓ when a job is finished), jobs for the next 7 days, overtime hours, unscheduled calls, open delays, and a **Needs attention** list. **✦ Today's briefing** lists where each person goes and what to bring, with a WhatsApp button per person. |
| **Ask the AI** | Questions like "Who is free tomorrow?" or "What keeps causing delays?". |
| **Import / backup** | Import the existing Excel file. Download or restore a JSON backup. |
| **Dark mode and shortcuts** | 🌙 button at the bottom of the sidebar. Press `?` to see keyboard shortcuts: `/` add with AI, `n` new job, `c` client call, `g` then `d`/`w`/`j`/`c` to jump to a page, `←` `→` `t` to move weeks. |

### How the AI works

* **With a Claude API key**, the app uses Claude (`claude-opus-5-5`) to plan calls, write recovery plans and briefings, read typed sentences and answer questions. Claude receives the team list and the schedule around the dates involved. The built-in engine still checks Claude's suggestions for clashes and offers alternatives.
* **Without a key**, everything still works using the built-in scheduler. It handles free-slot search, crew ranking by department, skills, past work for the client and weekly workload, bring-list templates, clash and overtime checks, and a sentence reader that understands times like *930am* or *2-5pm*, dates like *tomorrow*, *next Fri* or *5/1*, crew sizes like *at least 20* and client names from the Clients page. "Ask the AI" only handles a few fixed questions in this mode.

The sidebar shows which mode is active.

## Deploy on Vercel with Neon

### 1. Create the database (Neon)

1. In the [Neon console](https://console.neon.tech), create a project, for example `mquest-scheduler` in the Singapore region (AWS ap-southeast-1).
2. Click **Connect** and copy the **pooled** connection string. It looks like `postgresql://…-pooler….neon.tech/neondb?sslmode=require`.

You don't need to create tables: the app creates its single `records` table on first use. To check the connection from your PC first, run:

```bash
DATABASE_URL="postgresql://..." npm run db:setup
```

### 2. Deploy (Vercel)

1. Push this repository to GitHub.
2. In Vercel, click **Add New… → Project**, import the repository and keep the defaults. `vercel.json` already sets everything up.
3. Under **Settings → Environment Variables**, add the variables below, then click **Redeploy**.

| Variable | Value |
|---|---|
| `DATABASE_URL` | the Neon pooled connection string (**required**) |
| `APP_PASSWORD` | a password shared by the team. Strongly recommended: without it, anyone with the link can see and change the schedule. |
| `SESSION_SECRET` | any long random text. Changing it logs everyone out. |
| `ANTHROPIC_API_KEY` | optional. Turns on Claude for the AI features. |

You can skip copying `DATABASE_URL` by hand: add Neon from the Vercel **Marketplace** (Storage → Neon). That creates the database and sets `DATABASE_URL` for you; `POSTGRES_URL` also works.

4. Open `https://<your-project>.vercel.app/api/health`. You should see `"database":"neon"`.
5. Open the app, log in, and go to **Import / backup** to load the Excel schedule.

To load the Excel file from your PC instead:

```bash
DATABASE_URL="postgresql://..." npm run import -- Schedule.xlsx
```

How it is put together:

* Vercel serves the pages in `public/` directly.
* Every `/api/*` request runs the Express app in `api/index.js` as a serverless function. AI calls may take up to 60 seconds.
* Data is stored in Neon through its serverless HTTP driver. Vercel has no permanent disk, so `DATABASE_URL` is required there.

## Run it on a PC (optional)

Needs [Node.js](https://nodejs.org) 22 or newer.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000.

* Without `DATABASE_URL`, data is kept in `data/db.json`.
* To work against Neon instead, copy `.env.example` to `.env` and fill it in. `npm start` reads `.env` automatically.

### Turn on Claude

Either sign in with the Anthropic CLI (for running on your PC):

```bash
ant auth login
```

or set `ANTHROPIC_API_KEY`, from https://platform.claude.com. On Vercel, always use `ANTHROPIC_API_KEY`.

Optional settings:

* `CLAUDE_MODEL`: use a different model.
* `PORT`: run on a different port.
* `DATA_DIR`: store the local file somewhere other than `./data`.
* `AI_DISABLED=1`: force the built-in scheduler.

### Load the current Excel schedule

In the app, go to **Import / backup**, choose the `.xlsx` file and click **Import**. You can also run:

```bash
npm run import -- path/to/Schedule.xlsx
```

How the import reads the file:

* Every sheet named `Daily schedule - <Name>` becomes that person's bookings. New names are added to the team as Maintenance staff; change departments and skills under **Team**.
* Cells with the same text in consecutive time slots become one job, from the first slot to the last marked slot. Identical jobs on several people's sheets are merged into one job with several crew.
* Holiday and Off-in-Lieu become leave. Lunch, Travel and Meeting are recognised by their names. "OT" in a title marks the job as overtime.
* Other sheets, such as the Sheet2 notes, become to-do notes. A note can be turned into a job with **✦ Make job**.
* Past entries are marked done, because the Excel file has no status column.
* Importing again in *Merge* mode updates the same entries instead of duplicating them.

## Where data is kept

* **On Vercel:** in Neon Postgres, in one table, `records`. Each record (person, job, call, delay or note) is one row, stored as JSON. Neon keeps its own backups; you can also use **Download backup** in the app.
* **On a PC without `DATABASE_URL`:** in `data/db.json`. That folder is git-ignored, so staff names and client jobs are never pushed to GitHub.

## Project layout

```
api/index.js           Vercel serverless entry (wraps server/app.js)
server/app.js          API routes + optional password login
server/index.js        local server (npm start)
server/ai.js           Claude prompts + built-in fallback
server/importExcel.js  Excel template importer
server/store.js        storage: Neon Postgres, or a JSON file when DATABASE_URL is not set
scripts/db-setup.js    checks the Neon connection and creates the table
public/js/engine.js    scheduling rules (clashes, overtime, free slots, bring lists), shared by server and browser
public/js/app.js       the web interface
test/                  tests (npm test; set TEST_PG_URL to also test the database code against Postgres)
```

Overtime follows the current sheet: weekdays 08:00–17:30, Saturday until 13:30, and Sundays and nights count as OT. Change `WORK_START`, `WORK_END` and `SAT_END` in `public/js/engine.js` to adjust.

## Not included yet

* Login is one shared team password (`APP_PASSWORD`). There are no separate accounts or roles yet.
* Public holidays are not entered automatically. Add them as *leave* jobs.
* No reminders by WhatsApp or SMS. A good next step is to send each person their part of the daily briefing.
