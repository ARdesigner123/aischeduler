# MQuest AI Scheduler

A web app that replaces the "Daily schedule" Excel sheets. It plans jobs for the Engineering and Maintenance teams, logs client calls taken by the Staff Desk, and tracks delays and rework so the same problems stop repeating.

## What it does

| Area | What you get |
|---|---|
| **Week schedule** | Same layout as the Excel sheet: people down the side, days across. Click a space to add a job. Red outline = someone is double-booked, orange = not enough crew, **OT** = overtime. |
| **Jobs** | Each job has: client and site, date and time, who is going, how many people are needed, a **what-to-bring checklist** (tick items as they are packed), a **completion checklist** and a status. |
| **Add with AI** (top bar) | Type a plain sentence like *"Ah Wea and Yong Tack to NLB on Friday 9am-1pm, take out sensor, need 2 more people, bring ladder"*. The AI fills in the job form for you to check and save. |
| **Staff Desk calls** | Log a client call (client, product to fix, problem, priority, people needed, hours). Click **✦ Schedule** and the AI finds when the right people are free, picks the crew, writes the bring list and a checklist to prevent rework, and books the job. |
| **Delays & rework** | Report a delay on any job (for example "maintenance not done properly", missing tools, no manpower, site not ready). The AI writes a recovery plan: a follow-up visit with a free crew, other jobs affected, what to fix now, and how to prevent it next time. Charts show the main causes by reason, crew member and client. |
| **Dashboard** | Today's bookings, overtime hours, unscheduled calls, open delays, and a **Needs attention** list (double bookings, crew shortages, delayed jobs, unclosed jobs). **✦ Today's briefing** lists where each person goes and what to bring, ready to print or send. |
| **Ask the AI** | Questions like "Who is free tomorrow?" or "What keeps causing delays?". |
| **Import / backup** | Import the existing Excel file. Download or restore a JSON backup. |

### How the AI works

* **With a Claude API key**, the app uses Claude (`claude-opus-5-5`) to plan calls, write recovery plans and briefings, read typed sentences and answer questions. Claude receives the team list and the schedule around the dates involved. The built-in engine still checks Claude's suggestions for clashes and offers alternatives.
* **Without a key**, everything still works using the built-in scheduler. It handles free-slot search, crew ranking by department, skills, past work for the client and weekly workload, bring-list templates, clash and overtime checks, and a simple sentence reader. "Ask the AI" only handles a few fixed questions in this mode.

The sidebar shows which mode is active.

## Run it

Needs [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000. To make it available to the whole office, run it on a shared PC or server and open `http://<that-pc's-address>:3000` from other computers and phones on the same network.

### Turn on Claude

Either sign in with the Anthropic CLI:

```bash
ant auth login
```

or set an API key from https://platform.claude.com before starting:

```bash
ANTHROPIC_API_KEY=sk-ant-... npm start
```

Optional settings:

* `CLAUDE_MODEL`: use a different model.
* `PORT`: run on a different port.
* `DATA_DIR`: store data somewhere other than `./data`.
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

Everything is saved in `data/db.json`. That folder is in `.gitignore`, so staff names and client jobs are never pushed to GitHub. Back it up with **Download backup**, or copy the file.

## Project layout

```
server/index.js        web server and API
server/ai.js           Claude prompts + built-in fallback
server/importExcel.js  Excel template importer
server/store.js        JSON file storage
public/js/engine.js    scheduling rules (clashes, overtime, free slots, bring lists), shared by server and browser
public/js/app.js       the web interface
test/                  tests (npm test)
```

Overtime follows the current sheet: weekdays 08:00–17:30, Saturday until 13:30, and Sundays and nights count as OT. Change `WORK_START`, `WORK_END` and `SAT_END` in `public/js/engine.js` to adjust.

## Not included yet

* No login: anyone who can open the page can edit. Only run it on the office network, or put it behind a login before putting it on the internet.
* Public holidays are not entered automatically. Add them as *leave* jobs.
* No reminders by WhatsApp or SMS. A good next step is to send each person their part of the daily briefing.
