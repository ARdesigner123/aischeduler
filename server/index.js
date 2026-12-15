import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';
import { importWorkbook } from './importExcel.js';
import * as ai from './ai.js';
import { suggestItems, suggestSlots } from '../public/js/engine.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(here, '..', 'public')));

const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out);
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ error: err.message });
  }
};
const httpError = (status, message) => Object.assign(new Error(message), { status });
const today = (req) => (typeof req.body?.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.today) ? req.body.today : new Date().toISOString().slice(0, 10));

// ---------- state & CRUD ----------
app.get('/api/state', (req, res) => res.json({ ...store.getState(), ai: ai.aiStatus() }));

// ---------- Excel import / backup ----------
app.post(
  '/api/import',
  express.raw({ type: () => true, limit: '20mb' }),
  wrap(async (req) => {
    if (!req.body?.length) throw httpError(400, 'Upload an .xlsx file');
    const replace = req.query.mode === 'replace';
    const state = store.getState();
    const result = await importWorkbook(req.body, state.staff);
    if (replace) {
      store.replaceAll({ ...state, staff: result.staff, events: result.events, notes: result.notes.map((n) => ({ ...n, id: store.newId('not') })) });
    } else {
      // merge: re-importing the same sheet updates the Excel events instead of duplicating them
      const keep = state.events.filter((e) => !result.events.some((n) => n.id === e.id));
      const existingNotes = new Set(state.notes.map((n) => n.text));
      store.replaceAll({
        ...state,
        staff: result.staff,
        events: [...keep, ...result.events],
        notes: [...state.notes, ...result.notes.filter((n) => !existingNotes.has(n.text)).map((n) => ({ ...n, id: store.newId('not') }))],
      });
    }
    return { events: result.events.length, notes: result.notes.length, newStaff: result.newStaff };
  }),
);

app.get('/api/export', (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="mquest-scheduler-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(store.getState());
});
app.post('/api/restore', wrap((req) => {
  if (!Array.isArray(req.body?.events) || !Array.isArray(req.body?.staff)) throw httpError(400, 'Not a scheduler backup file');
  store.replaceAll(req.body);
  return { ok: true };
}));

// ---------- workflow actions ----------
// Staff Desk: turn a service request into a scheduled job.
app.post('/api/requests/:id/schedule', wrap((req) => {
  const r = store.get('requests', req.params.id);
  if (!r) throw httpError(404, 'Request not found');
  const b = req.body;
  const ev = store.insert('events', {
    title: b.title || `${r.client} - ${r.product}`,
    client: r.client || '',
    site: r.site || '',
    type: b.type || 'maintenance',
    department: b.department || r.department || 'Maintenance',
    date: b.date, start: b.start, end: b.end, allDay: false,
    assignees: b.assignees || [],
    manpowerRequired: Math.max(Number(r.manpowerNeeded) || 1, (b.assignees || []).length),
    bring: (b.bring || []).map((item) => ({ item, packed: false })),
    checklist: (b.checklist || []).map((item) => ({ item, done: false })),
    notes: [r.issue && `Issue reported: ${r.issue}`, r.contactName && `Contact: ${r.contactName} ${r.contactPhone || ''}`, b.reasoning && `Scheduler note: ${b.reasoning}`].filter(Boolean).join('\n'),
    status: 'scheduled',
    requestId: r.id,
  });
  store.update('requests', r.id, { status: r.status === 'rework' ? 'rework' : 'scheduled', eventIds: [...(r.eventIds || []), ev.id] });
  return ev;
}));

// Report a delay on a job: logs it and flags the job.
app.post('/api/delays', wrap((req) => {
  const b = req.body || {};
  const ev = b.eventId ? store.get('events', b.eventId) : null;
  const delay = store.insert('delays', {
    eventId: b.eventId || null,
    requestId: ev?.requestId || b.requestId || null,
    client: ev?.client || b.client || '',
    staffIds: ev?.assignees || [],
    reason: b.reason || 'Other',
    description: b.description || '',
    hoursLost: Number(b.hoursLost) || 0,
    reportedBy: b.reportedBy || '',
    reportedAt: new Date().toISOString(),
    resolved: false,
  });
  if (ev) store.update('events', ev.id, { status: 'delayed' });
  if (delay.requestId && /rework|not done properly/i.test(delay.reason)) store.update('requests', delay.requestId, { status: 'rework' });
  return delay;
}));

// Accept a recovery plan: create the follow-up job and close the delayed one.
app.post('/api/delays/:id/apply', wrap((req) => {
  const d = store.get('delays', req.params.id);
  if (!d) throw httpError(404, 'Delay not found');
  const ev = d.eventId ? store.get('events', d.eventId) : null;
  const { reschedule, extraItems = [], preventiveActions = [] } = req.body || {};
  let follow = null;
  if (reschedule?.date) {
    const bring = [...(ev?.bring || []).map((b) => ({ item: b.item, packed: false })), ...extraItems.filter((i) => !(ev?.bring || []).some((b) => b.item === i)).map((item) => ({ item, packed: false }))];
    follow = store.insert('events', {
      title: `${/rework|not done properly/i.test(d.reason) ? 'Rework' : 'Follow-up'}: ${ev?.title || d.client || 'job'}`,
      client: ev?.client || d.client || '', site: ev?.site || '', type: ev?.type || 'maintenance', department: ev?.department || 'Maintenance',
      date: reschedule.date, start: reschedule.start, end: reschedule.end, allDay: false,
      assignees: reschedule.assignees || ev?.assignees || [],
      manpowerRequired: Math.max(ev?.manpowerRequired || 1, (reschedule.assignees || []).length),
      bring, checklist: (ev?.checklist || []).map((c) => ({ item: c.item, done: false })),
      notes: `Follow-up for delay: ${d.reason}. ${d.description}`, status: 'scheduled', requestId: ev?.requestId || d.requestId || null, followUpOf: ev?.id || null,
    });
  }
  return store.update('delays', d.id, { followUpEventId: follow?.id || null, preventiveActions, resolved: true, resolvedAt: new Date().toISOString() });
}));

// ---------- AI ----------
app.post('/api/ai/command', wrap((req) => ai.parseCommand(store.getState(), String(req.body?.text || ''), today(req))));
app.post('/api/ai/plan-request/:id', wrap((req) => {
  const r = store.get('requests', req.params.id);
  if (!r) throw httpError(404, 'Request not found');
  return ai.planRequest(store.getState(), r, today(req));
}));
app.post('/api/ai/delay-plan/:id', wrap((req) => {
  const d = store.get('delays', req.params.id);
  if (!d) throw httpError(404, 'Delay not found');
  return ai.planDelay(store.getState(), d, today(req));
}));
app.post('/api/ai/briefing', wrap((req) => ai.briefing(store.getState(), req.body?.date || today(req))));
app.post('/api/ai/ask', wrap((req) => ai.ask(store.getState(), String(req.body?.question || ''), today(req))));
app.post('/api/ai/suggest-items', wrap((req) => ({ items: suggestItems(`${req.body?.title || ''} ${req.body?.type || ''} ${req.body?.notes || ''}`) })));
app.post('/api/ai/slots', wrap((req) => ({ options: suggestSlots({ state: store.getState(), from: today(req), ...req.body }) })));

// ---------- generic CRUD (registered last so the routes above win) ----------
app.param('col', (req, res, next, col) => (store.COLLECTIONS.includes(col) ? next() : res.status(404).json({ error: `Unknown collection ${col}` })));
app.get('/api/:col', (req, res) => res.json(store.list(req.params.col)));
app.post('/api/:col', wrap((req) => store.insert(req.params.col, req.body || {})));
app.put('/api/:col/:id', wrap((req) => store.update(req.params.col, req.params.id, req.body || {}) || Promise.reject(httpError(404, 'Not found'))));
app.delete('/api/:col/:id', wrap((req) => ({ ok: store.remove(req.params.col, req.params.id) })));

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  const s = ai.aiStatus();
  console.log(`MQuest AI Scheduler running on http://localhost:${PORT}`);
  console.log(s.enabled ? `AI: Claude (${s.model})` : 'AI: built-in scheduler only (set ANTHROPIC_API_KEY to enable Claude)');
});
