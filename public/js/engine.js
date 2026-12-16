// Scheduling engine shared by the browser and the server.
// Pure functions only: no DOM, no Node APIs.

export const DEPARTMENTS = ['Engineering', 'Maintenance', 'Staff Desk'];
export const EVENT_TYPES = ['job', 'maintenance', 'installation', 'troubleshoot', 'delivery', 'meeting', 'travel', 'office', 'break', 'leave', 'other'];
export const EVENT_STATUSES = ['scheduled', 'in_progress', 'done', 'delayed', 'cancelled'];
export const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
export const REQUEST_STATUSES = ['new', 'scheduled', 'in_progress', 'completed', 'rework', 'closed'];
export const DELAY_REASONS = [
  'Maintenance not done properly / rework',
  'Missing tools or materials',
  'Manpower shortage',
  'Client site not ready / no access',
  'Previous job overran',
  'Parts on order / supplier delay',
  'Transport / lorry issue',
  'Weather',
  'Other',
];

export const WORK_START = '08:00';
export const WORK_END = '17:30';
export const SAT_END = '13:30';

// ---------- time helpers ----------
export const toMin = (hhmm) => {
  if (!hhmm) return 0;
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
};
export const fromMin = (min) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};
export const parseDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
export const fmtDate = (date) => date.toISOString().slice(0, 10);
export const addDays = (iso, n) => {
  const d = parseDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate(d);
};
export const dayOfWeek = (iso) => parseDate(iso).getUTCDay(); // 0 = Sunday
export const weekStart = (iso) => {
  const dow = dayOfWeek(iso);
  return addDays(iso, dow === 0 ? -6 : 1 - dow); // Monday
};
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const prettyDate = (iso) => {
  const d = parseDate(iso);
  return `${DAY_NAMES[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};
export const durationMin = (ev) => (ev.allDay ? toMin(WORK_END) - toMin(WORK_START) : Math.max(0, toMin(ev.end) - toMin(ev.start)));

// Events that occupy a person (cancelled events and breaks do not block anyone).
export const isBlocking = (ev) => ev.status !== 'cancelled' && ev.type !== 'break';
const span = (ev) => (ev.allDay ? [0, 24 * 60] : [toMin(ev.start), toMin(ev.end)]);
export const overlaps = (a, b) => {
  const [as, ae] = span(a);
  const [bs, be] = span(b);
  return as < be && bs < ae;
};

// Overtime rule based on the MQuest schedule: weekdays 08:00-17:30,
// Saturday afternoons and Sundays/holidays are OT.
export function isOvertime(ev) {
  if (ev.type === 'leave' || ev.type === 'break') return false;
  if (ev.overtime) return true;
  const dow = dayOfWeek(ev.date);
  if (dow === 0) return true;
  const end = ev.allDay ? toMin(WORK_END) : toMin(ev.end);
  const start = ev.allDay ? toMin(WORK_START) : toMin(ev.start);
  if (dow === 6) return end > toMin(SAT_END);
  return end > toMin(WORK_END) || start < toMin(WORK_START);
}

// ---------- checks ----------
export function findConflicts(events) {
  const byKey = new Map();
  for (const ev of events) {
    if (!isBlocking(ev)) continue;
    for (const sid of ev.assignees || []) {
      const key = `${sid}|${ev.date}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(ev);
    }
  }
  const out = [];
  for (const [key, list] of byKey) {
    const [staffId, date] = key.split('|');
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (overlaps(list[i], list[j])) out.push({ staffId, date, a: list[i].id, b: list[j].id });
      }
    }
  }
  return out;
}

export function findShortages(events) {
  return events
    .filter((ev) => isBlocking(ev) && ev.type !== 'leave' && (ev.manpowerRequired || 0) > (ev.assignees || []).length)
    .map((ev) => ({ eventId: ev.id, date: ev.date, needed: ev.manpowerRequired, assigned: (ev.assignees || []).length }));
}

export function staffHours(staffId, events, from, to) {
  let min = 0;
  for (const ev of events) {
    if (!isBlocking(ev) || ev.type === 'leave') continue;
    if (ev.date < from || ev.date > to) continue;
    if ((ev.assignees || []).includes(staffId)) min += durationMin(ev);
  }
  return min / 60;
}

export function isFree(staffId, date, start, end, events, ignoreId) {
  const probe = { date, start, end };
  return !events.some(
    (ev) => ev.id !== ignoreId && ev.date === date && isBlocking(ev) && (ev.assignees || []).includes(staffId) && overlaps(ev, probe),
  );
}

// All alerts the dashboard shows, in one list.
export function buildAlerts(state, today) {
  const { events = [], staff = [], requests = [] } = state;
  const name = (id) => staff.find((s) => s.id === id)?.name || 'Unknown';
  const title = (id) => events.find((e) => e.id === id)?.title || 'event';
  const alerts = [];
  for (const c of findConflicts(events)) {
    if (c.date < today) continue;
    alerts.push({ level: 'danger', kind: 'conflict', date: c.date, eventIds: [c.a, c.b], text: `${name(c.staffId)} is double-booked on ${prettyDate(c.date)}: "${title(c.a)}" and "${title(c.b)}"` });
  }
  for (const s of findShortages(events)) {
    if (s.date < today) continue;
    alerts.push({ level: 'warning', kind: 'shortage', date: s.date, eventIds: [s.eventId], text: `"${title(s.eventId)}" on ${prettyDate(s.date)} needs ${s.needed} people, only ${s.assigned} assigned` });
  }
  for (const ev of events) {
    if (ev.status === 'delayed') alerts.push({ level: 'danger', kind: 'delayed', date: ev.date, eventIds: [ev.id], text: `"${ev.title}" (${prettyDate(ev.date)}) is marked delayed` });
    else if (ev.date < today && ev.date >= addDays(today, -14) && (ev.status === 'scheduled' || ev.status === 'in_progress') && !['break', 'leave', 'travel', 'meeting', 'office'].includes(ev.type))
      alerts.push({ level: 'warning', kind: 'unclosed', date: ev.date, eventIds: [ev.id], text: `"${ev.title}" (${prettyDate(ev.date)}) is past but not marked done` });
  }
  for (const r of requests) {
    if (r.status === 'new') alerts.push({ level: r.priority === 'urgent' ? 'danger' : 'info', kind: 'request', date: r.receivedAt?.slice(0, 10), requestId: r.id, text: `${r.priority === 'urgent' ? 'URGENT ' : ''}call from ${r.client || 'client'}: "${r.product || r.issue}" is not scheduled yet` });
  }
  const order = { danger: 0, warning: 1, info: 2 };
  return alerts.sort((a, b) => order[a.level] - order[b.level] || String(a.date).localeCompare(String(b.date)));
}

// ---------- slot finder ----------
// Finds options for a job of `durationHours` needing `crewSize` people.
// Returns up to `limit` options, each { date, start, end, assignees, score, notes }.
export function suggestSlots({ state, from, days = 14, durationHours = 4, crewSize = 1, department, skills = [], preferStaff = [], ignoreEventId, allowSaturday = true, limit = 5, dayWeight = 2 }) {
  const { staff = [], events = [] } = state;
  const dur = Math.round(durationHours * 60);
  const people = staff.filter((s) => s.active !== false && s.department !== 'Staff Desk');
  const wantSkills = skills.map((s) => s.toLowerCase());
  const options = [];

  for (let d = 0; d < days && options.length < limit * 3; d++) {
    const date = addDays(from, d);
    const dow = dayOfWeek(date);
    if (dow === 0) continue;
    if (dow === 6 && !allowSaturday) continue;
    const dayEnd = toMin(dow === 6 ? SAT_END : WORK_END);
    const ws = weekStart(date);
    let foundToday = 0;
    for (let t = toMin(WORK_START); t + dur <= dayEnd && foundToday < 2; t += 30) {
      const start = fromMin(t);
      const end = fromMin(t + dur);
      const free = people.filter((p) => isFree(p.id, date, start, end, events, ignoreEventId));
      if (free.length < crewSize) continue;
      const ranked = free
        .map((p) => {
          const pSkills = (p.skills || []).map((s) => s.toLowerCase());
          const skillHits = wantSkills.filter((w) => pSkills.some((ps) => ps.includes(w) || w.includes(ps))).length;
          const load = staffHours(p.id, events, ws, addDays(ws, 6));
          const score = (department && p.department === department ? 3 : 0) + skillHits * 2 + (preferStaff.includes(p.id) ? 4 : 0) - load / 10;
          return { p, score, load };
        })
        .sort((a, b) => b.score - a.score);
      const crew = ranked.slice(0, crewSize);
      const score = crew.reduce((s, c) => s + c.score, 0) - d * dayWeight - (t - toMin(WORK_START)) / 600;
      options.push({
        date,
        start,
        end,
        assignees: crew.map((c) => c.p.id),
        score: Math.round(score * 10) / 10,
        notes: crew.map((c) => `${c.p.name} (${c.p.department}, ${c.load.toFixed(1)}h booked that week)`).join('; '),
      });
      foundToday++;
      t += dur - 30; // next option on the same day starts after this one
    }
  }
  return options.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date)).slice(0, limit);
}

// ---------- what to bring ----------
const KIT = [
  { match: /heavy|carry|lifting|shift|pallet|crate/i, items: ['Trolley / pallet jack', 'Lifting straps & ropes', 'Moving blankets', 'Safety shoes & work gloves', 'Back support belt', 'Cable ties & tape'] },
  { match: /troubleshoot|sensor|repair|fault|faulty|electric|wiring|flicker|not working|broken|light/i, items: ['Multimeter', 'Laptop + cables', 'Spare sensors / fuses', 'Electrical tape', 'Screwdriver set', 'Torchlight'] },
  { match: /dismantl|remove|take out|unpack|packaging/i, items: ['Screwdriver set', 'Cordless drill', 'Box cutter', 'Trolley', 'Rubbish bags', 'Bubble wrap & tape', 'PPE (gloves, safety shoes)'] },
  { match: /maint|service|check|inspect/i, items: ['Maintenance checklist form', 'Basic toolbox', 'Cleaning kit', 'Spare parts for the unit', 'Camera/phone for before & after photos'] },
  { match: /lorry|deliver|collect|transport|move/i, items: ['Lorry booking confirmation', 'Trolley / pallet jack', 'Straps & ropes', 'Moving blankets', 'Delivery order (DO) for signature'] },
  { match: /marking|measure|survey|site visit/i, items: ['Measuring tape', 'Laser measure', 'Masking tape & marker', 'Drawings / floor plan', 'Camera/phone'] },
  { match: /marble|tile|stone/i, items: ['Marble / tiles', 'Tile adhesive', 'Cutting tool', 'Spacers', 'Gloves & goggles'] },
  { match: /install|acrylic|gantry|fix|mount/i, items: ['Power drill + bits', 'Screws, anchors & brackets', 'Spirit level', 'Measuring tape', 'Ladder', 'Silicone / adhesive', 'PPE (gloves, safety shoes)'] },
  { match: /tiktok|event|booth|exhibition|show/i, items: ['Event pass / access letter', 'Cable ties', 'Extension cords', 'Toolbox', 'Spare lights', 'Cleaning cloth'] },
];

export function suggestItems(text) {
  const items = [];
  for (const k of KIT.filter((x) => x.match.test(text || '')).slice(0, 1)) for (const i of k.items) if (!items.includes(i)) items.push(i);
  if (!items.length) items.push('Basic toolbox', 'PPE (gloves, safety shoes)', 'Job sheet for client signature');
  if (!items.some((i) => /job sheet|DO\b|form/i.test(i))) items.push('Job sheet for client signature');
  return items;
}

export function inferType(title) {
  const t = (title || '').toLowerCase();
  if (/holiday|off-in-lieu|off in lieu|leave|\bmc\b|\boff\b/.test(t)) return 'leave';
  if (/lunch|break/.test(t)) return 'break';
  if (/travel/.test(t)) return 'travel';
  if (/meeting/.test(t)) return 'meeting';
  if (/office|house ?keeping/.test(t)) return 'office';
  if (/troubleshoot|sensor|repair|fault|flicker|not working|broken/.test(t)) return 'troubleshoot';
  if (/install|marking/.test(t)) return 'installation';
  if (/maint|service/.test(t)) return 'maintenance';
  if (/lorry|deliver|collect|unload|receiving|carry|heavy|lift|shift/.test(t)) return 'delivery';
  return 'job';
}

// "RWS - Lorry" -> "RWS"
export function inferClient(title) {
  const t = (title || '').trim().replace(/\*$/, '');
  const type = inferType(t);
  if (['break', 'leave', 'travel', 'meeting', 'office'].includes(type)) return '';
  const parts = t.split(/\s+-\s*|\s*-\s+/);
  let c = parts[0].trim();
  if (/^(collect|dismantle|unpack|install|installation|prepare|purchase|take|buy|send|pick|fix|repair|check)\b/i.test(c)) return '';
  if (parts.length === 1) c = c.replace(/\b(outlet|hq|preparation)\b/gi, '').trim() || c;
  return c.split(/\s+/).length <= 3 ? c : '';
}
