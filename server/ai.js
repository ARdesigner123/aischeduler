// AI features. Each function uses Claude when credentials are configured and
// falls back to the built-in scheduling engine otherwise, so the app always works.
import Anthropic from '@anthropic-ai/sdk';
import { parseJobText } from '../public/js/parser.js';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addDays, DAY_NAMES, dayOfWeek, DELAY_REASONS, durationMin, EVENT_TYPES, findConflicts, isFree, isOvertime,
  prettyDate, suggestItems, suggestSlots, toMin, fromMin, buildAlerts, weekStart, inferType, inferClient,
} from '../public/js/engine.js';

const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';

function hasCredentials() {
  if (process.env.AI_DISABLED === '1') return false;
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return true;
  // `ant auth login` stores a profile the SDK picks up automatically.
  return fs.existsSync(path.join(os.homedir(), '.config', 'anthropic'));
}

let client = null;
const getClient = () => (client ??= new Anthropic());

export const aiStatus = () => ({ enabled: hasCredentials(), model: hasCredentials() ? MODEL : null });

const SYSTEM = `You are the scheduling assistant for MQuest, a Singapore company that installs, fixes and maintains products for clients.
Teams: Engineering, Maintenance (field crew), and the Staff Desk (takes client calls and books jobs).
Working hours are Mon-Fri 08:00-17:30 and Sat 08:00-13:30. Saturday afternoon, Sunday, public holidays and night work are overtime (OT).
Your goals: put the right people on each job, make sure they bring the right tools and materials, avoid double-booking,
keep overtime low, and prevent delays and rework caused by maintenance that was not done properly.
Only use staff IDs and event IDs that appear in the data you are given. Dates are YYYY-MM-DD, times are 24h HH:MM.
Be concise and practical: the readers are busy field staff and coordinators.`;

async function askClaude(schema, userContent, effort = 'medium') {
  const res = await getClient().beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort, format: betaZodOutputFormat(schema) },
    system: SYSTEM,
    messages: [{ role: 'user', content: userContent }],
  });
  if (res.stop_reason === 'refusal') throw new Error('The AI declined this request.');
  if (res.stop_reason === 'max_tokens') throw new Error('The AI response was cut off.');
  if (!res.parsed_output) throw new Error('The AI returned an unreadable answer.');
  return res.parsed_output;
}

// Runs the Claude path, or the fallback when AI is off or the call fails.
async function withFallback(aiFn, fallbackFn) {
  if (!hasCredentials()) return { source: 'engine', ...(await fallbackFn()) };
  try {
    return { source: 'claude', ...(await aiFn()) };
  } catch (err) {
    let reason = err.message;
    if (err instanceof Anthropic.AuthenticationError) reason = 'API key not accepted';
    else if (err instanceof Anthropic.RateLimitError) reason = 'rate limited';
    else if (err instanceof Anthropic.APIConnectionError) reason = 'could not reach the Claude API';
    else if (err instanceof Anthropic.APIError) reason = `Claude API error ${err.status}`;
    console.warn('[ai] falling back to engine:', reason);
    return { source: 'engine', warning: `AI unavailable (${reason}); used the built-in scheduler.`, ...(await fallbackFn()) };
  }
}

// ---------- context helpers ----------
const staffLine = (s) => `- ${s.id}: ${s.name} | ${s.department} | skills: ${(s.skills || []).join(', ') || 'n/a'}${s.active === false ? ' | INACTIVE' : ''}`;

function eventLine(ev, staff) {
  const who = (ev.assignees || []).map((id) => staff.find((s) => s.id === id)?.name || id).join(', ') || 'unassigned';
  const when = ev.allDay ? 'all day' : `${ev.start}-${ev.end}`;
  const bring = (ev.bring || []).map((b) => b.item).join(', ');
  return `- ${ev.id} | ${ev.date} (${DAY_NAMES[dayOfWeek(ev.date)].slice(0, 3)}) ${when} | ${ev.title}${ev.client ? ` [client ${ev.client}]` : ''} | type ${ev.type} | status ${ev.status} | crew: ${who}${ev.manpowerRequired > (ev.assignees || []).length ? ` (needs ${ev.manpowerRequired})` : ''}${isOvertime(ev) ? ' | OT' : ''}${bring ? ` | bring: ${bring}` : ''}`;
}

function scheduleContext(state, from, to) {
  const evs = state.events.filter((e) => e.date >= from && e.date <= to && e.status !== 'cancelled').sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  return `STAFF:\n${state.staff.map(staffLine).join('\n') || '(none)'}\n\nSCHEDULE ${from} to ${to}:\n${evs.map((e) => eventLine(e, state.staff)).join('\n') || '(nothing booked)'}`;
}

const todayISO = () => new Date().toISOString().slice(0, 10);

// ---------- 1. natural-language quick add ----------
const EventDraft = z.object({
  title: z.string().describe('short job title, max ~6 words, starting with the client short name, e.g. "RWS – Carry gantries to casino"'),
  client: z.string().describe('client name exactly as in the CLIENTS list when it matches, else empty'),
  site: z.string().describe('where exactly: location detail + client address, e.g. "Casino Basement 1 · 8 Sentosa Gateway, ..."'),
  type: z.enum(EVENT_TYPES),
  date: z.string().describe('YYYY-MM-DD'),
  start: z.string().describe('HH:MM 24h'),
  end: z.string().describe('HH:MM 24h'),
  allDay: z.boolean(),
  assignees: z.array(z.string()).describe('staff IDs from the STAFF list only'),
  manpowerRequired: z.number(),
  bring: z.array(z.string()),
  notes: z.string(),
});
const CommandResult = z.object({
  event: EventDraft,
  unknownPeople: z.array(z.string()).describe('people named in the text who are not in the STAFF list'),
  hints: z.array(z.string()).describe('short notes about anything you had to guess (date, end time, client...)'),
});

const clientLines = (clients = []) => clients.map((c) => `- ${c.name} (short: ${c.short || c.name}; also called: ${(c.aliases || []).join(', ')})${c.address ? ` | address: ${c.address}` : ''}`).join('\n') || '(none)';

export async function parseCommand(state, text, today = todayISO(), nowMin = 0) {
  const ctx = { staff: state.staff, clients: state.clients || [], today, nowMin };
  const local = parseJobText(text, ctx);
  const done = (r) => ({ action: 'create_event', note: null, message: r.hints.length ? 'Draft ready. Please check the highlighted guesses.' : 'Draft ready. Please check it before saving.', ...r });
  return withFallback(
    async () => {
      const out = await askClaude(
        CommandResult,
        `Today is ${today} (${DAY_NAMES[dayOfWeek(today)]}), time now ${fromMin(nowMin)}.\n${scheduleContext(state, today, addDays(today, 14))}\n\nCLIENTS:\n${clientLines(ctx.clients)}\n\nA coordinator typed this (may have typos and no punctuation):\n"""${text}"""\n\nA simple rule-based reader produced this draft; fix anything it got wrong:\n${JSON.stringify(local.event)}\n\nRules: keep the title SHORT (max ~6 words, client short name first); the full original text goes in notes. Match the client to the CLIENTS list (abbreviations like RWS count) and put the specific location (e.g. casino basement 1) plus the client's address in site. Read times like "930am" or "9 30pm" as 09:30 / 21:30. Words like "ends at", "until", "till", "finish by", "done by" give the END time; "start", "from", "arrive", "meet at" give the START time. Never replace a time the text gives with a guess. If only an end time is given, keep it and pick a sensible start. If no end time, estimate a realistic one from the work. If no date, use today when the start time is still ahead, else the next working day. manpowerRequired = the number of people the text asks for (e.g. "at least 20" -> 20), never less than the people named. Names not in STAFF go in unknownPeople. Give a practical bring list for the actual work.`,
        'low',
      );
      const known = new Set(state.staff.map((s) => s.id));
      out.event.assignees = out.event.assignees.filter((id) => known.has(id));
      // times the coordinator actually typed always win over the model's guess
      if (local.timesGiven.start) out.event.start = local.event.start;
      if (local.timesGiven.end) out.event.end = local.event.end;
      if (out.event.end <= out.event.start) out.event.end = local.event.end;
      out.event.notes = out.event.notes?.includes(text) ? out.event.notes : [text, out.event.notes].filter(Boolean).join('\n');
      return done({ event: out.event, unknownPeople: out.unknownPeople, hints: out.hints });
    },
    () => done({ event: local.event, unknownPeople: local.unknownPeople, hints: local.hints }),
  );
}

// ---------- 2. schedule a service request (Staff Desk call) ----------
const PlanResult = z.object({
  date: z.string(),
  start: z.string(),
  end: z.string(),
  assignees: z.array(z.string()),
  title: z.string(),
  bring: z.array(z.string()),
  reasoning: z.string().describe('2-4 sentences: why this slot and crew'),
  risks: z.array(z.string()).describe('things that could cause delay or rework, and how to avoid them'),
  checklist: z.array(z.string()).describe('steps the crew must complete and verify before marking the job done'),
});

export async function planRequest(state, req, today = todayISO()) {
  const priorityDays = { urgent: 0, high: 1, normal: 2, low: 5 }[req.priority] ?? 2;
  const from = req.preferredDate && req.preferredDate >= today ? req.preferredDate : addDays(today, priorityDays === 0 ? 0 : 1);
  const hours = Number(req.estimatedHours) || 4;
  const crewSize = Math.max(1, Number(req.manpowerNeeded) || 1);
  const pastWork = state.events.filter((e) => req.client && e.client && e.client.toLowerCase() === req.client.toLowerCase()).slice(-5);
  const slots = suggestSlots({ state, from, days: 21, durationHours: hours, crewSize, department: req.department || 'Maintenance', skills: req.skills || [], preferStaff: pastWork.flatMap((e) => e.assignees || []), dayWeight: { urgent: 6, high: 4, normal: 2, low: 1 }[req.priority] ?? 2 });
  const pastDelays = state.delays.filter((d) => d.client && req.client && d.client.toLowerCase() === req.client.toLowerCase());
  const title = `${req.client ? `${req.client} - ` : ''}${req.product || 'Service'}${req.issue ? ` (${req.issue.slice(0, 40)})` : ''}`;

  const fallback = () => {
    const best = slots[0];
    if (!best) return { date: from, start: '08:00', end: fromMin(toMin('08:00') + hours * 60), assignees: [], title, bring: suggestItems(`${req.product} ${req.issue}`), reasoning: 'No free crew found in the next 3 weeks. Pick a date and crew by hand, or plan this job as overtime.', risks: ['No free manpower in the normal working hours'], checklist: defaultChecklist(req), options: [] };
    return {
      ...best, title,
      bring: suggestItems(`${req.product} ${req.issue} ${req.type || ''}`),
      reasoning: `Earliest good slot from ${prettyDate(from)} (priority ${req.priority}) where ${crewSize} people are free for ${hours}h: ${best.notes}.`,
      risks: [
        ...(pastDelays.length ? [`${pastDelays.length} earlier delay(s) with this client: ${pastDelays.map((d) => d.reason).join('; ')}`] : []),
        'Confirm site access and parts with the client the day before.',
      ],
      checklist: defaultChecklist(req),
      options: slots,
    };
  };

  return withFallback(
    async () => {
      const out = await askClaude(
        PlanResult,
        `Today is ${today}.\n${scheduleContext(state, addDays(today, -14), addDays(today, 28))}\n\nPAST DELAYS WITH THIS CLIENT:\n${pastDelays.map((d) => `- ${d.reportedAt?.slice(0, 10)}: ${d.reason} - ${d.description}`).join('\n') || '(none)'}\n\nNEW SERVICE REQUEST (call taken by Staff Desk):\n${JSON.stringify(req, null, 2)}\n\nFREE SLOTS the engine found (crew is free for the whole slot):\n${slots.map((s, i) => `${i + 1}. ${s.date} ${s.start}-${s.end} crew ${s.assignees.join(', ')} - ${s.notes}`).join('\n') || '(none in normal hours)'}\n\nPick the best slot and crew for this request. Prefer one of the free slots; if you choose something else, it must not double-book anyone. Consider priority, skills, who has worked for this client before, workload balance, overtime, and travel between sites. Give the crew a specific bring list and a completion checklist that prevents rework.`,
        'medium',
      );
      const known = new Set(state.staff.map((s) => s.id));
      out.assignees = out.assignees.filter((id) => known.has(id));
      const clash = out.assignees.filter((id) => !isFree(id, out.date, out.start, out.end, state.events));
      return { ...out, options: slots, ...(clash.length ? { warning: `Check: ${clash.map((id) => state.staff.find((s) => s.id === id)?.name).join(', ')} already has something at that time.` } : {}) };
    },
    fallback,
  );
}

function defaultChecklist(req) {
  return [
    'Confirm the fault with the client on arrival and take "before" photos',
    `Fix / service: ${req.product || 'the unit'}`,
    'Test the unit fully with the client present',
    'Take "after" photos and clean up the work area',
    'Get the job sheet signed by the client',
    'Update the job status in the scheduler',
  ];
}

// ---------- 3. delay / rework recovery plan ----------
const DelayPlan = z.object({
  summary: z.string(),
  rootCause: z.string(),
  reschedule: z.object({ date: z.string(), start: z.string(), end: z.string(), assignees: z.array(z.string()) }).nullable(),
  knockOn: z.array(z.string()).describe('other jobs affected and what to do about them'),
  correctiveActions: z.array(z.string()),
  preventiveActions: z.array(z.string()).describe('changes so this does not happen again'),
  extraItems: z.array(z.string()).describe('items to add to the bring list of the follow-up job'),
});

export async function planDelay(state, delay, today = todayISO()) {
  const ev = state.events.find((e) => e.id === delay.eventId);
  const crew = ev?.assignees || [];
  const hours = ev ? Math.max(1, durationMin(ev) / 60) : 4;
  const from = delay.earliestDate && delay.earliestDate > today ? delay.earliestDate : addDays(today, 1);
  const slots = suggestSlots({ state, from, days: 14, durationHours: Math.min(hours, 9), crewSize: Math.max(1, crew.length), preferStaff: crew, ignoreEventId: ev?.id });
  const similar = state.delays.filter((d) => d.id !== delay.id && d.reason === delay.reason);

  const fallback = () => {
    const best = slots[0];
    const sameCrewLater = ev ? state.events.filter((e) => e.id !== ev.id && e.date >= today && e.date <= addDays(today, 7) && (e.assignees || []).some((a) => crew.includes(a))) : [];
    return {
      summary: `${ev ? `"${ev.title}" on ${prettyDate(ev.date)}` : 'Job'} delayed: ${delay.reason}.`,
      rootCause: delay.description || delay.reason,
      reschedule: best ? { date: best.date, start: best.start, end: best.end, assignees: best.assignees } : null,
      knockOn: sameCrewLater.slice(0, 5).map((e) => `${prettyDate(e.date)} ${e.start}: "${e.title}" uses the same crew; check it is not affected.`),
      correctiveActions: ['Call the client to apologise and confirm the new date', 'Assign a senior person to check the work before closing the job'],
      preventiveActions: preventive(delay.reason),
      extraItems: /tool|material|part/i.test(delay.reason) ? ['Items that were missing last time (see delay notes)'] : [],
      ...(similar.length >= 2 ? { pattern: `This is the ${similar.length + 1}th delay for "${delay.reason}". Consider a process change.` } : {}),
    };
  };

  return withFallback(
    async () => {
      const out = await askClaude(
        DelayPlan,
        `Today is ${today}.\n${scheduleContext(state, addDays(today, -7), addDays(today, 21))}\n\nDELAY REPORT:\n${JSON.stringify({ ...delay, event: ev ? eventLine(ev, state.staff) : null }, null, 2)}\n\nEARLIER DELAYS WITH THE SAME REASON: ${similar.length}\n${similar.slice(-5).map((d) => `- ${d.description}`).join('\n')}\n\nFREE SLOTS for the follow-up job (same crew preferred):\n${slots.map((s, i) => `${i + 1}. ${s.date} ${s.start}-${s.end} crew ${s.assignees.join(', ')}`).join('\n') || '(none)'}\n\nWrite a recovery plan: the follow-up slot (or null if not needed), knock-on effects on other jobs, corrective actions now, and preventive actions so MQuest does not repeat this (especially for rework caused by maintenance not done properly).`,
        'medium',
      );
      return { ...out, ...(similar.length >= 2 ? { pattern: `This is the ${similar.length + 1}th delay for "${delay.reason}".` } : {}) };
    },
    fallback,
  );
}

function preventive(reason) {
  const map = {
    [DELAY_REASONS[0]]: ['Use a completion checklist with before/after photos for every maintenance job', 'Supervisor spot-checks a sample of finished jobs each week', 'Client signs off only after a full test'],
    [DELAY_REASONS[1]]: ['Pack and tick the bring list the day before', 'Keep a standard kit per job type in the store'],
    [DELAY_REASONS[2]]: ['Book extra manpower when a job needs more than 2 people', 'Check the week view for overloaded staff every Friday'],
    [DELAY_REASONS[3]]: ['Staff Desk confirms access and site readiness with the client the day before'],
    [DELAY_REASONS[4]]: ['Leave a buffer between jobs at different sites', 'Plan travel time in the schedule'],
    [DELAY_REASONS[5]]: ['Order parts when the call is logged, not on the job day'],
    [DELAY_REASONS[6]]: ['Book the lorry 2 days ahead and confirm the morning before'],
  };
  return map[reason] || ['Review this delay in the weekly maintenance meeting'];
}

// ---------- 4. daily briefing ----------
const Briefing = z.object({
  headline: z.string(),
  people: z.array(z.object({ staffId: z.string(), name: z.string(), plan: z.string(), bring: z.array(z.string()) })),
  warnings: z.array(z.string()),
  tips: z.array(z.string()),
});

export async function briefing(state, date = todayISO()) {
  const dayEvents = state.events.filter((e) => e.date === date && e.status !== 'cancelled');
  const fallback = () => {
    const people = state.staff
      .filter((s) => s.active !== false)
      .map((s) => {
        const mine = dayEvents.filter((e) => (e.assignees || []).includes(s.id)).sort((a, b) => a.start.localeCompare(b.start));
        return {
          staffId: s.id,
          name: s.name,
          plan: mine.length ? mine.map((e) => `${e.allDay ? 'All day' : `${e.start}-${e.end}`} ${e.title}${isOvertime(e) ? ' (OT)' : ''}`).join('; ') : 'Nothing booked - available',
          bring: [...new Set(mine.flatMap((e) => (e.bring || []).filter((b) => !b.packed).map((b) => b.item)))],
        };
      });
    const warnings = buildAlerts(state, date).filter((a) => a.date === date).map((a) => a.text);
    return { headline: `${prettyDate(date)}: ${dayEvents.filter((e) => e.type !== 'break').length} bookings for ${people.filter((p) => !p.plan.startsWith('Nothing')).length} people`, people, warnings, tips: [] };
  };
  return withFallback(
    async () =>
      askClaude(
        Briefing,
        `${scheduleContext(state, addDays(date, -1), addDays(date, 2))}\n\nOPEN ALERTS:\n${buildAlerts(state, date).map((a) => `- ${a.text}`).join('\n') || '(none)'}\n\nWrite the morning briefing for ${date} (${DAY_NAMES[dayOfWeek(date)]}). One entry per active staff member (include people with nothing booked, saying they are available). For each, list where to go and when, and what to bring. Then warnings (clashes, shortages, OT, tight travel) and up to 3 practical tips to avoid delays today.`,
        'low',
      ),
    fallback,
  );
}

// ---------- 5. ask anything about the schedule ----------
const Answer = z.object({ answer: z.string().describe('plain text, short paragraphs or "- " bullet lines') });

export async function ask(state, question, today = todayISO()) {
  return withFallback(
    async () =>
      askClaude(
        Answer,
        `Today is ${today}.\n${scheduleContext(state, addDays(today, -30), addDays(today, 45))}\n\nOPEN SERVICE REQUESTS:\n${state.requests.filter((r) => !['completed', 'closed'].includes(r.status)).map((r) => `- ${r.id} ${r.client}: ${r.product} - ${r.issue} (${r.priority}, ${r.status})`).join('\n') || '(none)'}\n\nDELAYS (last 20):\n${state.delays.slice(-20).map((d) => `- ${d.reportedAt?.slice(0, 10)} ${d.reason}: ${d.description}`).join('\n') || '(none)'}\n\nQUESTION: ${question}`,
        'medium',
      ),
    () => ({ answer: fallbackAnswer(state, question, today) }),
  );
}

function fallbackAnswer(state, q, today) {
  const lower = q.toLowerCase();
  const person = state.staff.find((s) => lower.includes(s.name.toLowerCase()));
  if (/free|available/.test(lower)) {
    const date = /tomorrow/.test(lower) ? addDays(today, 1) : today;
    const free = state.staff.filter((s) => s.active !== false && isFree(s.id, date, '08:00', '17:30', state.events));
    return `Free all day on ${prettyDate(date)}: ${free.map((s) => s.name).join(', ') || 'nobody'}.`;
  }
  if (person) {
    const upcoming = state.events.filter((e) => e.date >= today && (e.assignees || []).includes(person.id)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 8);
    return upcoming.length ? `${person.name}'s next bookings:\n${upcoming.map((e) => `- ${prettyDate(e.date)} ${e.allDay ? 'all day' : `${e.start}-${e.end}`}: ${e.title}`).join('\n')}` : `${person.name} has nothing booked from today.`;
  }
  if (/conflict|clash|double/.test(lower)) {
    const c = findConflicts(state.events).filter((x) => x.date >= today);
    return c.length ? `${c.length} clash(es) found. See the Dashboard alerts.` : 'No double bookings from today onwards.';
  }
  if (/overtime|\bot\b/.test(lower)) {
    const ws = weekStart(today);
    const ot = state.events.filter((e) => e.date >= ws && e.date <= addDays(ws, 6) && isOvertime(e));
    return `${ot.length} overtime booking(s) this week:\n${ot.map((e) => `- ${prettyDate(e.date)} ${e.title}`).join('\n')}`;
  }
  return 'Free-form questions need the Claude API to be set up (see README). Without it I can answer: "who is free tomorrow?", "<name>\'s schedule", "any clashes?", "overtime this week".';
}

export { suggestItems };
