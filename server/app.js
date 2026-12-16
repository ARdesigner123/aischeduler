// The Express app. Used by server/index.js (local) and api/index.js (Vercel).
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';
import { importWorkbook } from './importExcel.js';
import * as ai from './ai.js';
import { suggestItems, suggestSlots } from '../public/js/engine.js';
import { DEFAULT_CLIENTS } from '../public/js/parser.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '4mb' })); // Vercel caps request bodies at 4.5 MB
app.use(express.static(path.join(here, '..', 'public'))); // on Vercel the CDN serves public/ instead

const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out);
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : `Server error: ${err.message}` });
  }
};
const httpError = (status, message) => Object.assign(new Error(message), { status });
const today = (req) => (typeof req.body?.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.today) ? req.body.today : new Date().toISOString().slice(0, 10));

// ---------- optional shared password (set APP_PASSWORD) ----------
const PASSWORD = process.env.APP_PASSWORD || '';
const COOKIE = 'mq_session';
const sessionToken = () => crypto.createHmac('sha256', `${PASSWORD}|${process.env.SESSION_SECRET || ''}`).update('mquest-scheduler').digest('hex');
const readCookie = (req, name) => (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1];
const sameToken = (a = '', b = '') => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const loggedIn = (req) => !PASSWORD || sameToken(readCookie(req, COOKIE), sessionToken());

app.get('/api/health', wrap(async () => {
  await store.init();
  return { ok: true, database: store.driver, ai: ai.aiStatus().enabled, passwordProtected: !!PASSWORD };
}));
app.post('/api/login', (req, res) => {
  if (!PASSWORD) return res.json({ ok: true });
  if (!sameToken(crypto.createHash('sha256').update(String(req.body?.password || '')).digest('hex'), crypto.createHash('sha256').update(PASSWORD).digest('hex')))
    return res.status(401).json({ error: 'Wrong password' });
  const secure = req.headers['x-forwarded-proto'] === 'https' || process.env.VERCEL ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${sessionToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});
app.use('/api', (req, res, next) => (loggedIn(req) ? next() : res.status(401).json({ error: 'login required' })));

// ---------- state ----------
// Fills the Clients page with the built-in client list once (deleting them later is respected).
async function seedClients(state) {
  if (state.settings.some((x) => x.id === 'clients-seeded')) return state;
  const have = new Set(state.clients.map((c) => c.name.toLowerCase()));
  for (const c of DEFAULT_CLIENTS) if (!have.has(c.name.toLowerCase())) state.clients.push(await store.insert('clients', { id: `cli_${c.short.toLowerCase().replace(/[^a-z0-9]+/g, '')}`, ...c, contact: '', phone: '', notes: '' }));
  state.settings.push(await store.insert('settings', { id: 'clients-seeded', value: true }));
  return state;
}
const nowMin = (req) => (Number.isFinite(Number(req.body?.nowMin)) ? Number(req.body.nowMin) : new Date().getUTCHours() * 60 + new Date().getUTCMinutes());

app.get('/api/state', wrap(async () => ({ ...(await seedClients(await store.getState())), ai: ai.aiStatus(), auth: { passwordProtected: !!PASSWORD } })));

// ---------- Excel import / backup ----------
app.post(
  '/api/import',
  express.raw({ type: () => true, limit: '4mb' }),
  wrap(async (req) => {
    if (!req.body?.length) throw httpError(400, 'Upload an .xlsx file');
    const replace = req.query.mode === 'replace';
    const state = await store.getState();
    const result = await importWorkbook(req.body, state.staff, today(req));
    const newNotes = (notes) => notes.map((n) => ({ ...n, id: store.newId('not') }));
    if (replace) {
      await store.replaceAll({ ...state, staff: result.staff, events: result.events, notes: newNotes(result.notes) });
    } else {
      // merge: re-importing the same sheet updates the Excel events instead of duplicating them
      const ids = new Set(result.events.map((e) => e.id));
      const existingNotes = new Set(state.notes.map((n) => n.text));
      await store.replaceAll({
        ...state,
        staff: result.staff,
        events: [...state.events.filter((e) => !ids.has(e.id)), ...result.events],
        notes: [...state.notes, ...newNotes(result.notes.filter((n) => !existingNotes.has(n.text)))],
      });
    }
    return { events: result.events.length, notes: result.notes.length, newStaff: result.newStaff };
  }),
);

app.get('/api/export', wrap(async (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="mquest-scheduler-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(await store.getState());
}));
app.post('/api/restore', wrap(async (req) => {
  if (!Array.isArray(req.body?.events) || !Array.isArray(req.body?.staff)) throw httpError(400, 'Not a scheduler backup file');
  await store.replaceAll(req.body);
  return { ok: true };
}));

// ---------- workflow actions ----------
// Staff Desk: turn a service request into a scheduled job.
app.post('/api/requests/:id/schedule', wrap(async (req) => {
  const r = await store.get('requests', req.params.id);
  if (!r) throw httpError(404, 'Request not found');
  const b = req.body || {};
  const ev = await store.insert('events', {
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
  await store.update('requests', r.id, { status: r.status === 'rework' ? 'rework' : 'scheduled', eventIds: [...(r.eventIds || []), ev.id] });
  return ev;
}));

// Report a delay on a job: logs it and flags the job.
app.post('/api/delays', wrap(async (req) => {
  const b = req.body || {};
  const ev = b.eventId ? await store.get('events', b.eventId) : null;
  const delay = await store.insert('delays', {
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
  if (ev) await store.update('events', ev.id, { status: 'delayed' });
  if (delay.requestId && /rework|not done properly/i.test(delay.reason)) await store.update('requests', delay.requestId, { status: 'rework' });
  return delay;
}));

// Accept a recovery plan: create the follow-up job and close the delay.
app.post('/api/delays/:id/apply', wrap(async (req) => {
  const d = await store.get('delays', req.params.id);
  if (!d) throw httpError(404, 'Delay not found');
  const ev = d.eventId ? await store.get('events', d.eventId) : null;
  const { reschedule, extraItems = [], preventiveActions = [] } = req.body || {};
  let follow = null;
  if (reschedule?.date) {
    const bring = [...(ev?.bring || []).map((b) => ({ item: b.item, packed: false })), ...extraItems.filter((i) => !(ev?.bring || []).some((b) => b.item === i)).map((item) => ({ item, packed: false }))];
    follow = await store.insert('events', {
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
const need = async (col, id, label) => (await store.get(col, id)) || Promise.reject(httpError(404, `${label} not found`));
app.post('/api/ai/command', wrap(async (req) => ai.parseCommand(await store.getState(), String(req.body?.text || ''), today(req), nowMin(req))));
app.post('/api/ai/plan-request/:id', wrap(async (req) => ai.planRequest(await store.getState(), await need('requests', req.params.id, 'Request'), today(req))));
app.post('/api/ai/delay-plan/:id', wrap(async (req) => ai.planDelay(await store.getState(), await need('delays', req.params.id, 'Delay'), today(req))));
app.post('/api/ai/briefing', wrap(async (req) => ai.briefing(await store.getState(), req.body?.date || today(req))));
app.post('/api/ai/ask', wrap(async (req) => ai.ask(await store.getState(), String(req.body?.question || ''), today(req))));
app.post('/api/ai/suggest-items', wrap(async (req) => ({ items: suggestItems(`${req.body?.title || ''} ${req.body?.type || ''} ${req.body?.notes || ''}`) })));
app.post('/api/ai/slots', wrap(async (req) => ({ options: suggestSlots({ state: await store.getState(), from: today(req), ...req.body }) })));

// ---------- generic CRUD (registered last so the routes above win) ----------
app.param('col', (req, res, next, col) => (store.COLLECTIONS.includes(col) ? next() : res.status(404).json({ error: `Unknown collection ${col}` })));
app.get('/api/:col', wrap(async (req) => store.list(req.params.col)));
app.post('/api/:col', wrap(async (req) => store.insert(req.params.col, req.body || {})));
app.put('/api/:col/:id', wrap(async (req) => (await store.update(req.params.col, req.params.id, req.body || {})) || Promise.reject(httpError(404, 'Not found'))));
app.delete('/api/:col/:id', wrap(async (req) => ({ ok: await store.remove(req.params.col, req.params.id) })));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

export default app;
