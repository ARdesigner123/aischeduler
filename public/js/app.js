import {
  DEPARTMENTS, EVENT_TYPES, EVENT_STATUSES, PRIORITIES, REQUEST_STATUSES, DELAY_REASONS,
  addDays, weekStart, prettyDate, dayOfWeek, DAY_NAMES, isOvertime, findConflicts, findShortages,
  buildAlerts, staffHours, isFree, durationMin, suggestItems, inferType, toMin,
} from './engine.js';
import { parseJobText, matchClient } from './parser.js';

// ---------- state & api ----------
let S = { staff: [], events: [], requests: [], delays: [], notes: [], clients: [], ai: { enabled: false } };
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const ui = { week: weekStart(today()), jobFilter: { q: '', status: 'open', staff: '' }, deskFilter: 'open' };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
    headers: opts.raw ? { 'Content-Type': 'application/octet-stream' } : { 'Content-Type': 'application/json' },
    body: opts.raw ? opts.body : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') {
    showLogin();
    throw new Error('Please log in');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Shown when the server has APP_PASSWORD set and this browser is not logged in.
function showLogin() {
  if ($('#login-form')) return;
  const { el } = modal({
    title: 'MQuest AI Scheduler',
    body: `<form id="login-form"><div class="field"><label>Team password</label><input type="password" id="login-pw" autocomplete="current-password" autofocus></div>
      <div id="login-err" class="warn-line"></div><button class="btn primary" style="width:100%">Log in</button></form>`,
  });
  $('.x', el).remove();
  $('.modal-bg').replaceWith($('.modal-bg').cloneNode(true)); // drop click-outside-to-close
  const form = $('#login-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/login', { body: { password: $('#login-pw').value } });
      $('#modal-root').innerHTML = '';
      await reload();
    } catch (err) {
      $('#login-err').textContent = err.message;
    }
  };
  $('#login-pw').focus();
}
async function reload() {
  S = await api('/api/state');
  render();
}
const save = async (col, item) => (item.id ? api(`/api/${col}/${item.id}`, { method: 'PUT', body: item }) : api(`/api/${col}`, { body: item }));
const del = (col, id) => api(`/api/${col}/${id}`, { method: 'DELETE' });

// ---------- helpers ----------
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const staffName = (id) => S.staff.find((s) => s.id === id)?.name || '?';
const names = (ids = []) => ids.map(staffName).join(', ') || '<span class="muted">unassigned</span>';
const when = (ev) => (ev.allDay ? 'All day' : `${ev.start}–${ev.end}`);
const statusTag = (st) => `<span class="status ${h(st)}">${h(String(st).replace('_', ' '))}</span>`;
const opt = (values, sel, labels) => values.map((v, i) => `<option value="${h(v)}" ${v === sel ? 'selected' : ''}>${h(labels ? labels[i] : v)}</option>`).join('');
const STANDARD_STEPS = ['Take "before" photos', 'Confirm the work with the client on site', 'Test everything with the client present', 'Take "after" photos and clean up', 'Get the job sheet signed'];
const hue = (s = '') => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const clientColor = (name) => (name ? `hsl(${hue(name)} 65% 50%)` : 'var(--mnt)');
const initials = (name = '?') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const avatar = (name, size = 22) => `<span class="av" style="--h:${hue(name)};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px" title="${h(name)}">${h(initials(name))}</span>`;
const avatars = (ids = []) => (ids.length ? `<span class="avs">${ids.map((id) => avatar(staffName(id), 20)).join('')}</span> ${h(ids.map(staffName).join(', '))}` : '<span class="muted">unassigned</span>');
const findClient = (text) => (text ? matchClient(text, S.clients)?.client || S.clients.find((c) => c.name.toLowerCase() === text.toLowerCase().trim()) : null);
const waNumber = (phone = '') => {
  const d = String(phone).replace(/\D/g, '');
  return d.length === 8 ? `65${d}` : d; // Singapore numbers without country code
};
const jobMessage = (e) => `*${e.title}*\n📅 ${prettyDate(e.date)} ${e.allDay ? 'all day' : `${e.start}–${e.end}`}${e.site ? `\n📍 ${e.site}` : ''}${e.assignees?.length ? `\n👷 ${e.assignees.map(staffName).join(', ')}` : ''}${e.manpowerRequired > (e.assignees?.length || 0) ? ` (need ${e.manpowerRequired})` : ''}${e.bring?.length ? `\n🧰 Bring: ${e.bring.map((b) => b.item || b).join(', ')}` : ''}${e.site ? `\n🗺 https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(e.site)}` : ''}`;

function countUp(root) {
  $$('[data-count]', root).forEach((n) => {
    const target = Number(n.dataset.count);
    const suffix = n.dataset.suffix || '';
    const dec = target % 1 ? 1 : 0;
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 700);
      n.textContent = (target * (1 - (1 - k) ** 3)).toFixed(dec) + suffix;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

// A small burst of confetti when a job is marked done.
function celebrate(from) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = from?.getBoundingClientRect?.() || { left: innerWidth / 2, top: innerHeight / 3, width: 0, height: 0 };
  const colors = ['#2459d6', '#7a4cc2', '#0f8a6b', '#f5a524', '#e5484d'];
  for (let i = 0; i < 28; i++) {
    const p = document.createElement('i');
    p.className = 'confetti';
    p.style.left = `${r.left + r.width / 2}px`;
    p.style.top = `${r.top + r.height / 2}px`;
    p.style.background = colors[i % colors.length];
    p.style.setProperty('--dx', `${(Math.random() - 0.5) * 260}px`);
    p.style.setProperty('--dy', `${-60 - Math.random() * 160}px`);
    p.style.setProperty('--rot', `${Math.random() * 720}deg`);
    document.body.appendChild(p);
    setTimeout(() => p.remove(), 1100);
  }
}

function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = `<span>${h(msg)}</span>${undo ? '<button id="toast-undo">Undo</button>' : ''}`;
  t.classList.add('show');
  if (undo) $('#toast-undo').onclick = () => (t.classList.remove('show'), undo());
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), undo ? 6000 : 2800);
}
async function busy(btn, fn) {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${btn.dataset.busy || 'Working…'}`;
  try {
    return await fn();
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = old;
  }
}

function modal({ title, body, footer = '', wide }) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-bg"><div class="modal" ${wide ? 'style="width:min(980px,100%)"' : ''}><header><h2>${title}</h2><button class="x" data-close>×</button></header><div class="body">${body}</div>${footer ? `<footer>${footer}</footer>` : ''}</div></div>`;
  const bg = $('.modal-bg', root);
  const close = () => (root.innerHTML = '');
  bg.addEventListener('mousedown', (e) => e.target === bg && close());
  $$('[data-close]', root).forEach((b) => b.addEventListener('click', close));
  return { el: $('.modal', root), close };
}

// ---------- router ----------
const VIEWS = { dashboard, schedule, jobs, desk, delays, team, clients, notes, ask, settings };
function render() {
  const view = (location.hash || '#dashboard').slice(1).split('/')[0];
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  const openCalls = S.requests.filter((r) => r.status === 'new').length;
  const openDelays = S.delays.filter((d) => !d.resolved).length;
  $('#count-desk').textContent = openCalls || '';
  $('#count-delays').textContent = openDelays || '';
  $('#count-clients').textContent = S.clients.length || '';
  $('#ai-badge').innerHTML = (S.ai?.enabled ? `AI: <b>Claude</b><br><span class="muted">${h(S.ai.model)}</span>` : `AI: <b>built-in scheduler</b><br><span class="muted">Add an API key for Claude (see README)</span>`)
    + (S.auth?.passwordProtected ? `<br><a href="#" id="logout" style="color:#93a0b8">Log out</a>` : '');
  $('#logout')?.addEventListener('click', async (e) => (e.preventDefault(), await api('/api/logout', { body: {} }), location.reload()));
  const v = $('#view');
  if (ui.lastView !== view) v.classList.remove('enter'), void v.offsetWidth, v.classList.add('enter');
  ui.lastView = view;
  (VIEWS[view] || dashboard)(v);
}
window.addEventListener('hashchange', render);

// ======================================================================
// Dashboard
// ======================================================================
function dashboard(el) {
  const t = today();
  const ws = weekStart(t);
  const we = addDays(ws, 6);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const alerts = buildAlerts(S, t);
  const weekEv = S.events.filter((e) => e.date >= ws && e.date <= we && e.status !== 'cancelled' && !['break', 'leave'].includes(e.type));
  const otHours = weekEv.filter(isOvertime).reduce((s, e) => s + durationMin(e) * (e.assignees?.length || 1), 0) / 60;
  const todayEv = S.events.filter((e) => e.date === t && e.status !== 'cancelled' && e.type !== 'break').sort((a, b) => a.start.localeCompare(b.start));
  const openDelays = S.delays.filter((d) => !d.resolved);
  const last30 = S.delays.filter((d) => d.reportedAt >= addDays(t, -30));
  const greet = nowMin < 12 * 60 ? 'Good morning' : nowMin < 18 * 60 ? 'Good afternoon' : 'Good evening';
  const next7 = [...Array(7)].map((_, i) => addDays(t, i)).map((d) => ({ d, n: S.events.filter((e) => e.date === d && e.status !== 'cancelled' && !['break', 'leave'].includes(e.type)).length, crew: new Set(S.events.filter((e) => e.date === d && e.status !== 'cancelled' && e.type !== 'break').flatMap((e) => e.assignees || [])).size }));
  const maxN = Math.max(1, ...next7.map((x) => x.n));
  const active = S.staff.filter((s) => s.active !== false && s.department !== 'Staff Desk').length;
  const doneToday = todayEv.filter((e) => e.status === 'done').length;

  const stat = (n, lbl, icon, color = '', suffix = '') => `<div class="card stat"><div class="ico">${icon}</div><div class="num" data-count="${n}" data-suffix="${suffix}" style="${color ? `color:${color}` : ''}">0${suffix}</div><div class="lbl">${lbl}</div></div>`;
  el.innerHTML = `
    <div class="hero">
      <div><h1>${greet} 👋</h1><div class="sub">${DAY_NAMES[dayOfWeek(t)]}, ${prettyDate(t).slice(4)} · ${todayEv.length ? `${doneToday} of ${todayEv.length} jobs done today` : 'nothing booked today'}</div>
        <div class="progress hero-bar"><span style="width:${todayEv.length ? (doneToday / todayEv.length) * 100 : 0}%"></span></div></div>
      <div class="row"><button class="btn glass" onclick="location.hash='#schedule'">📅 Week</button><button class="btn ai" id="btn-brief" data-busy="Writing briefing…">✦ Today's briefing</button></div>
    </div>
    <div class="cards">
      ${stat(todayEv.length, 'bookings today', '🗓️')}
      ${stat(weekEv.length, 'jobs this week', '🧰')}
      ${stat(Math.round(otHours * 10) / 10, 'overtime man-hours this week', '🌙', '', 'h')}
      ${stat(S.requests.filter((r) => r.status === 'new').length, 'client calls to schedule', '📞')}
      ${stat(openDelays.length, `open delays · ${last30.length} in 30 days`, '⛔', openDelays.length ? 'var(--danger)' : '')}
    </div>
    <div id="brief-out"></div>
    <div class="two-col">
      <div class="card"><div class="row"><h2>Today</h2><span class="spacer"></span><span class="muted small">click ✓ when a job is finished</span></div>
        ${todayEv.length ? `<div class="timeline">${todayEv.map((e) => {
          const state = e.status === 'done' ? 'done' : nowMin >= toMin(e.end) ? 'late' : nowMin >= toMin(e.start) ? 'now' : 'next';
          return `<div class="tl ${state} status-${e.status}" data-ev="${e.id}"><div class="tl-time">${e.allDay ? 'All day' : `${e.start}<br><span>${e.end}</span>`}</div><div class="tl-dot"></div>
            <div class="tl-body"><b>${h(e.title)}</b> ${isOvertime(e) ? '<span class="tag ot">OT</span>' : ''} ${state === 'now' && e.status !== 'done' ? '<span class="tag live">● now</span>' : ''}
              <div class="muted small">${avatars(e.assignees)} ${e.site ? `· 📍 ${h(e.site.split(' · ')[0])}` : ''}</div></div>
            ${e.status !== 'done' && !['leave', 'travel'].includes(e.type) ? `<button class="btn small done-btn" data-done="${e.id}" title="Mark done">✓</button>` : '<span class="tick">✓</span>'}</div>`;
        }).join('')}</div>` : '<div class="empty-art">☕<div>Nothing booked today.</div></div>'}
      </div>
      <div>
        <div class="card" style="margin-bottom:16px"><h2>Next 7 days</h2>
          <div class="bars">${next7.map((x) => `<div class="barcol" title="${x.n} jobs, ${x.crew} of ${active} people busy"><div class="bv"><span style="height:${(x.n / maxN) * 100}%" class="${x.crew >= active && active ? 'full' : ''}"></span></div><b>${x.n}</b><small>${x.d === t ? 'Today' : DAY_NAMES[dayOfWeek(x.d)].slice(0, 3)}</small></div>`).join('')}</div>
          <div class="muted small">Red bar = everyone is already busy that day.</div></div>
        <div class="card"><h2>Needs attention <span class="pill">${alerts.length}</span></h2>
          ${alerts.length ? alerts.slice(0, 10).map((a) => `<div class="alert ${a.level}" data-ev="${h(a.eventIds?.[0] || '')}" data-req="${h(a.requestId || '')}">${a.level === 'danger' ? '⛔' : a.level === 'warning' ? '⚠️' : 'ℹ️'} <span>${h(a.text)}</span></div>`).join('') : '<div class="empty-art">✅<div>All clear. No clashes, shortages or unscheduled calls.</div></div>'}
          ${alerts.length > 10 ? `<div class="muted small">+${alerts.length - 10} more</div>` : ''}</div>
      </div>
    </div>`;

  countUp(el);
  $$('[data-ev]', el).forEach((n) => n.dataset.ev && n.addEventListener('click', (ev) => !ev.target.closest('[data-done]') && openEvent(S.events.find((e) => e.id === n.dataset.ev))));
  $$('[data-req]', el).forEach((n) => n.dataset.req && n.addEventListener('click', () => openRequest(S.requests.find((r) => r.id === n.dataset.req))));
  $$('[data-done]', el).forEach((b) => (b.onclick = () => busy(b, async () => {
    const e = S.events.find((x) => x.id === b.dataset.done);
    await save('events', { ...e, status: 'done' });
    if (e.requestId) {
      const r = S.requests.find((x) => x.id === e.requestId);
      if (r && !['completed', 'closed'].includes(r.status)) await save('requests', { ...r, status: 'completed' });
    }
    celebrate(b);
    await reload();
  })));
  $('#btn-brief').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const b = await api('/api/ai/briefing', { body: { date: t, today: t } });
    $('#brief-out').innerHTML = `<div class="ai-box pop"><div class="row"><h2 style="margin:0">✦ ${h(b.headline)}</h2><span class="spacer"></span><span class="src">${b.source === 'claude' ? 'by Claude' : 'built-in scheduler'}</span></div>
      ${b.warning ? `<div class="warn-line">${h(b.warning)}</div>` : ''}
      <table class="list" style="margin-top:10px"><thead><tr><th>Who</th><th>Plan</th><th>Bring</th><th class="no-print"></th></tr></thead><tbody>
      ${b.people.map((p) => {
        const s = S.staff.find((x) => x.id === p.staffId || x.name === p.name);
        const msg = `Hi ${p.name}, your plan for ${prettyDate(t)}:\n${p.plan}${p.bring.length ? `\n\nPlease bring: ${p.bring.join(', ')}` : ''}\n\n– MQuest Scheduler`;
        return `<tr><td>${avatar(p.name)} <b>${h(p.name)}</b></td><td>${h(p.plan)}</td><td class="small">${h(p.bring.join(', ')) || '<span class="muted">—</span>'}</td>
          <td class="no-print"><a class="btn small wa" target="_blank" rel="noopener" href="https://wa.me/${h(waNumber(s?.phone))}?text=${encodeURIComponent(msg)}">WhatsApp</a></td></tr>`;
      }).join('')}</tbody></table>
      ${b.warnings?.length ? `<h3 style="margin-top:10px">Warnings</h3><ul class="tight">${b.warnings.map((w) => `<li>${h(w)}</li>`).join('')}</ul>` : ''}
      ${b.tips?.length ? `<h3>Tips</h3><ul class="tight">${b.tips.map((w) => `<li>${h(w)}</li>`).join('')}</ul>` : ''}
      <button class="btn small no-print" onclick="window.print()">🖨 Print</button></div>`;
  }));
}

// ======================================================================
// Week schedule (like the Excel sheet: people down the side, days across)
// Drag a job onto another day or person to move it.
// ======================================================================
function schedule(el) {
  const days = [...Array(7)].map((_, i) => addDays(ui.week, i));
  const t = today();
  const conflictIds = new Set(findConflicts(S.events).flatMap((c) => [c.a, c.b]));
  const shortIds = new Set(findShortages(S.events).map((s) => s.eventId));
  const deptFilter = ui.dept || '';
  const q = (ui.schedQ || '').toLowerCase();
  const people = S.staff.filter((s) => s.active !== false && (!deptFilter || s.department === deptFilter)).sort((a, b) => DEPARTMENTS.indexOf(a.department) - DEPARTMENTS.indexOf(b.department) || a.name.localeCompare(b.name));
  const unassigned = S.events.filter((e) => days.includes(e.date) && !(e.assignees || []).length && e.status !== 'cancelled');
  const match = (e) => !q || `${e.title} ${e.client} ${e.site}`.toLowerCase().includes(q);

  const chip = (e) => `<div class="chip type-${e.type} dept-${h(e.department)} status-${e.status} ${conflictIds.has(e.id) ? 'conflict' : ''} ${shortIds.has(e.id) ? 'short' : ''} ${match(e) ? '' : 'dim'}" draggable="true" data-ev="${e.id}" title="${h(e.title)}${e.site ? `\n📍 ${h(e.site)}` : ''}" style="--cc:${clientColor(e.client)}">
      <div class="t">${when(e)} ${isOvertime(e) ? '<span class="tag ot">OT</span>' : ''} ${shortIds.has(e.id) ? `<span class="tag ot">${e.assignees.length}/${e.manpowerRequired}</span>` : ''}</div>
      ${e.status === 'delayed' ? '⛔ ' : e.status === 'done' ? '✓ ' : ''}${h(e.title)}${(e.bring || []).length ? `<div class="mini-progress"><span style="width:${((e.bring || []).filter((b) => b.packed).length / e.bring.length) * 100}%"></span></div>` : ''}</div>`;
  const cellEvents = (sid, d) => S.events.filter((e) => e.date === d && (e.assignees || []).includes(sid) && e.status !== 'cancelled').sort((a, b) => a.start.localeCompare(b.start));
  const load = (sid, d) => staffHours(sid, S.events, d, d);

  el.innerHTML = `
    <div class="page-head"><div><h1>Week schedule</h1><div class="muted">Drag a job to move it to another day or person. Click an empty space to add one. <span class="legend"><i class="lg-c"></i> double-booked <i class="lg-s"></i> crew short</span></div></div>
      <div class="row">
        <input id="sched-q" placeholder="🔎 Highlight client / job" value="${h(ui.schedQ || '')}" style="width:190px">
        <select id="dept-filter" style="width:auto"><option value="">All departments</option>${opt(DEPARTMENTS, deptFilter)}</select>
        <div class="seg"><button id="wk-prev" title="Previous week (←)">◀</button><button id="wk-today">This week</button><button id="wk-next" title="Next week (→)">▶</button></div>
        <input type="date" id="wk-date" value="${ui.week}" style="width:auto">
        <button class="btn" onclick="window.print()">🖨</button>
      </div></div>
    <div class="week"><table>
      <thead><tr><th class="corner">Team</th>${days.map((d) => `<th class="${d === t ? 'today' : ''} ${dayOfWeek(d) % 6 === 0 ? 'weekend' : ''}">${DAY_NAMES[dayOfWeek(d)].toUpperCase()}<br><span class="muted small">${prettyDate(d).slice(4)}</span></th>`).join('')}</tr></thead>
      <tbody>
        ${people.map((p) => {
          const wk = staffHours(p.id, S.events, days[0], days[6]);
          return `<tr><td class="person"><div class="row" style="gap:8px;flex-wrap:nowrap">${avatar(p.name, 30)}<div><b>${h(p.name)}</b><br><span class="tag ${h(p.department)}">${h(p.department)}</span></div></div>
            <div class="cap" title="${wk.toFixed(1)}h of 44h week"><span style="width:${Math.min(100, (wk / 44) * 100)}%" class="${wk > 44 ? 'over' : ''}"></span></div><div class="muted small">${wk.toFixed(1)}h booked</div></td>
          ${days.map((d) => `<td class="cell drop ${d === t ? 'today' : ''} ${dayOfWeek(d) % 6 === 0 ? 'weekend' : ''}" data-staff="${p.id}" data-date="${d}" style="--load:${Math.min(1, load(p.id, d) / 9)}">${cellEvents(p.id, d).map(chip).join('')}</td>`).join('')}</tr>`;
        }).join('')}
        ${unassigned.length ? `<tr><td class="person"><b>Needs crew</b><br><span class="muted small">no one assigned</span></td>${days.map((d) => `<td class="cell drop" data-date="${d}">${unassigned.filter((e) => e.date === d).map(chip).join('')}</td>`).join('')}</tr>` : ''}
        ${!people.length ? `<tr><td colspan="8"><div class="empty">No team members yet. Import your Excel schedule (Import / backup) or add people under Team.</div></td></tr>` : ''}
      </tbody></table></div>`;

  $('#wk-prev').onclick = () => ((ui.week = addDays(ui.week, -7)), render());
  $('#wk-next').onclick = () => ((ui.week = addDays(ui.week, 7)), render());
  $('#wk-today').onclick = () => ((ui.week = weekStart(today())), render());
  $('#wk-date').onchange = (e) => e.target.value && ((ui.week = weekStart(e.target.value)), render());
  $('#dept-filter').onchange = (e) => ((ui.dept = e.target.value), render());
  $('#sched-q').oninput = (e) => {
    ui.schedQ = e.target.value;
    const qq = ui.schedQ.toLowerCase();
    $$('.chip', el).forEach((c) => {
      const ev = S.events.find((x) => x.id === c.dataset.ev);
      c.classList.toggle('dim', !!qq && !`${ev.title} ${ev.client} ${ev.site}`.toLowerCase().includes(qq));
    });
  };
  $$('.chip', el).forEach((c) => {
    c.addEventListener('click', (e) => (e.stopPropagation(), openEvent(S.events.find((x) => x.id === c.dataset.ev))));
    c.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', JSON.stringify({ id: c.dataset.ev, from: c.closest('td').dataset.staff || '' }));
      e.dataTransfer.effectAllowed = 'move';
      c.classList.add('dragging');
    });
    c.addEventListener('dragend', () => c.classList.remove('dragging'));
  });
  $$('td.cell', el).forEach((cell) => {
    cell.addEventListener('click', () => openEvent({ date: cell.dataset.date, assignees: cell.dataset.staff ? [cell.dataset.staff] : [] }));
    cell.addEventListener('dragover', (e) => (e.preventDefault(), cell.classList.add('over')));
    cell.addEventListener('dragleave', () => cell.classList.remove('over'));
    cell.addEventListener('drop', async (e) => {
      e.preventDefault();
      cell.classList.remove('over');
      let data;
      try { data = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; }
      const ev = S.events.find((x) => x.id === data.id);
      if (!ev) return;
      const to = cell.dataset.staff || '';
      let assignees = [...(ev.assignees || [])];
      if (to && data.from !== to) assignees = [...new Set(assignees.filter((a) => a !== data.from).concat(to))];
      if (ev.date === cell.dataset.date && assignees.join() === (ev.assignees || []).join()) return;
      const moved = { ...ev, date: cell.dataset.date, assignees };
      const clash = assignees.filter((sid) => !isFree(sid, moved.date, moved.allDay ? '00:00' : moved.start, moved.allDay ? '23:59' : moved.end, S.events, ev.id));
      await save('events', moved);
      await reload();
      toast(`Moved "${ev.title}" to ${prettyDate(moved.date)}${to && data.from !== to ? ` · ${staffName(to)}` : ''}${clash.length ? ` ⚠️ ${clash.map(staffName).join(', ')} double-booked` : ''}`, async () => {
        await save('events', ev);
        await reload();
      });
    });
  });
}

// ======================================================================
// Job editor
// ======================================================================
function openEvent(ev = {}, extra = {}) {
  const isNew = !ev.id;
  const e = {
    title: '', client: '', site: '', type: 'job', department: 'Maintenance', date: today(), start: '08:30', end: '17:30', allDay: false,
    assignees: [], manpowerRequired: 1, bring: [], checklist: [], notes: '', status: 'scheduled', overtime: false, ...structuredClone(ev),
  };
  e.bring = (e.bring || []).map((b) => (typeof b === 'string' ? { item: b, packed: false } : b));
  e.checklist = (e.checklist || []).map((b) => (typeof b === 'string' ? { item: b, done: false } : b));
  const delaysHere = S.delays.filter((d) => d.eventId === e.id);
  const unknown = [...(extra.unknownPeople || [])];
  const hints = extra.hints || [];

  const { el, close } = modal({
    title: isNew ? (extra.fromText ? '✦ New job from your message' : 'New job') : 'Edit job',
    wide: true,
    body: `
      ${hints.length ? `<div class="guess"><b>Please check:</b><ul class="tight">${hints.map((x) => `<li>${h(x)}</li>`).join('')}</ul></div>` : ''}
      <div class="field"><label>Job title <span class="muted">(short)</span></label><input name="title" class="title-input" value="${h(e.title)}" placeholder="e.g. RWS – Install acrylic panels"></div>
      <div class="grid2">
        <div class="field"><label>Client</label><input name="client" list="client-list" value="${h(e.client)}" placeholder="Start typing… e.g. RWS">
          <datalist id="client-list">${S.clients.map((c) => `<option value="${h(c.name)}">${h(c.short || '')}</option>`).join('')}</datalist></div>
        <div class="field"><label>Site / address <a id="map-link" class="small" target="_blank" rel="noopener" style="float:right">📍 Open map</a></label><input name="site" value="${h(e.site)}" placeholder="e.g. Casino Basement 1 · 8 Sentosa Gateway"></div>
      </div>
      <div class="grid3">
        <div class="field"><label>Date</label><input type="date" name="date" value="${h(e.date)}"></div>
        <div class="grid2"><div class="field"><label>Start</label><input type="time" name="start" value="${h(e.start)}"></div><div class="field"><label>End</label><input type="time" name="end" value="${h(e.end)}"></div></div>
        <div class="grid2"><div class="field"><label>Type</label><select name="type">${opt(EVENT_TYPES, e.type)}</select></div><div class="field"><label>Department</label><select name="department">${opt(DEPARTMENTS, e.department)}</select></div></div>
      </div>
      <div class="row" style="margin-bottom:12px">
        <div class="seg" id="status-seg">${EVENT_STATUSES.map((st) => `<button type="button" data-st="${st}" class="${st === e.status ? 'on' : ''} st-${st}">${st.replace('_', ' ')}</button>`).join('')}</div>
        <span class="spacer"></span>
        <label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" name="allDay" ${e.allDay ? 'checked' : ''} style="width:auto"> All day</label>
        <label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" name="overtime" ${e.overtime ? 'checked' : ''} style="width:auto"> Mark as OT</label>
        <span id="ot-hint" class="tag ot" style="display:none">Overtime</span>
      </div>
      <div class="field"><label>Who is going <span class="muted">(red = already booked at that time)</span> <span id="crew-count" class="tag" style="float:right"></span></label><div class="people" id="people"></div>
        <div id="unknown" class="row" style="margin-top:6px"></div></div>
      <div class="grid2" style="align-items:end">
        <div class="field"><label>People needed</label><div class="stepper"><button type="button" data-step="-1">−</button><input type="number" min="0" name="manpowerRequired" value="${h(e.manpowerRequired)}"><button type="button" data-step="1">+</button></div></div>
        <div class="field"><button class="btn small" type="button" id="find-crew">✦ Fill crew with free people</button></div>
      </div>
      <div class="grid2">
        <div class="field"><label>What to bring <span id="pack-pct" class="muted"></span></label><div class="progress"><span id="pack-bar"></span></div><div class="checklist" id="bring"></div>
          <div class="row" style="margin-top:6px"><input id="bring-add" placeholder="Add item and press Enter"><button class="btn small" id="bring-ai" type="button">✦ Suggest</button></div></div>
        <div class="field"><label>Completion checklist (prevents rework)</label><div class="checklist" id="check"></div>
          <div class="row" style="margin-top:6px"><input id="check-add" placeholder="Add step and press Enter"><button class="btn small" id="check-std" type="button">Standard steps</button></div></div>
      </div>
      <div class="field"><label>Notes <span class="muted">(the original message is kept here)</span></label><textarea name="notes">${h(e.notes)}</textarea></div>
      ${delaysHere.length ? `<div class="alert danger">⛔ ${delaysHere.length} delay report(s) on this job: ${delaysHere.map((d) => h(d.reason)).join('; ')}</div>` : ''}
      ${e.requestId ? `<div class="muted small">Linked to Staff Desk call ${h(e.requestId)}</div>` : ''}`,
    footer: `${!isNew ? '<button class="btn danger" id="ev-del">Delete</button><button class="btn" id="ev-delay">Report delay</button><button class="btn" id="ev-dup">Duplicate</button>' : ''}<button class="btn wa" id="ev-wa" type="button">WhatsApp crew</button><span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn primary" id="ev-save">Save</button>`,
  });

  const f = (n) => $(`[name="${n}"]`, el);
  let status = e.status;
  const read = () => ({
    ...e,
    title: f('title').value.trim(), client: f('client').value.trim(), site: f('site').value.trim(), date: f('date').value, start: f('start').value, end: f('end').value,
    type: f('type').value, department: f('department').value, allDay: f('allDay').checked, overtime: f('overtime').checked, status,
    manpowerRequired: Number(f('manpowerRequired').value) || 0, notes: f('notes').value,
    assignees: $$('#people input:checked', el).map((i) => i.value),
  });
  const drawPeople = (also = []) => {
    const cur = read();
    if (Array.isArray(also)) cur.assignees.push(...also);
    $('#people', el).innerHTML = S.staff.filter((s) => s.active !== false || cur.assignees.includes(s.id)).map((s) => {
      const busyNow = cur.date && !isFree(s.id, cur.date, cur.allDay ? '00:00' : cur.start, cur.allDay ? '23:59' : cur.end, S.events, e.id);
      return `<label class="${busyNow ? 'busy' : ''}" title="${busyNow ? 'Already booked at this time' : ''}"><input type="checkbox" value="${s.id}" ${cur.assignees.includes(s.id) ? 'checked' : ''}> ${avatar(s.name, 18)} ${h(s.name)}</label>`;
    }).join('') || '<span class="muted">Add team members under Team first.</span>';
    $$('#people input', el).forEach((c) => (c.onchange = drawCount));
    $('#unknown', el).innerHTML = unknown.length ? `<span class="muted small">Mentioned but not in Team:</span> ${unknown.map((n) => `<button type="button" class="btn small" data-add-person="${h(n)}">＋ Add ${h(n)} to team</button>`).join('')}` : '';
    $$('[data-add-person]', el).forEach((b) => (b.onclick = () => busy(b, async () => {
      const s = await save('staff', { name: b.dataset.addPerson, department: f('department').value || 'Maintenance', skills: [], phone: '', active: true });
      S.staff.push(s);
      unknown.splice(unknown.indexOf(b.dataset.addPerson), 1);
      drawPeople([s.id]);
      toast(`${s.name} added to the team`);
    })));
    $('#ot-hint', el).style.display = cur.date && isOvertime(cur) ? '' : 'none';
    drawCount();
  };
  const drawCount = () => {
    const cur = read();
    const c = $('#crew-count', el);
    c.textContent = `${cur.assignees.length} / ${cur.manpowerRequired || 0} crew`;
    c.className = `tag ${cur.assignees.length < cur.manpowerRequired ? 'ot' : 'okt'}`;
  };
  const drawList = (id, arr, key) => {
    $(id, el).innerHTML = arr.map((b, i) => `<div class="item ${b[key] ? 'done' : ''}"><input type="checkbox" data-i="${i}" ${b[key] ? 'checked' : ''}><span>${h(b.item)}</span><button class="x" data-rm="${i}" type="button" style="font-size:14px">✕</button></div>`).join('') || '<span class="muted small">Nothing yet</span>';
    $$(`${id} input`, el).forEach((c) => (c.onchange = () => ((arr[c.dataset.i][key] = c.checked), drawList(id, arr, key))));
    $$(`${id} [data-rm]`, el).forEach((b) => (b.onclick = () => (arr.splice(b.dataset.rm, 1), drawList(id, arr, key))));
    if (id === '#bring') {
      const pct = e.bring.length ? Math.round((e.bring.filter((b) => b.packed).length / e.bring.length) * 100) : 0;
      $('#pack-bar', el).style.width = `${pct}%`;
      $('#pack-pct', el).textContent = e.bring.length ? `${pct}% packed` : '';
    }
  };
  const addOnEnter = (inputId, arr, listId, key) => $(inputId, el).addEventListener('keydown', (ev2) => {
    if (ev2.key !== 'Enter' || !ev2.target.value.trim()) return;
    ev2.preventDefault();
    arr.push({ item: ev2.target.value.trim(), [key]: false });
    ev2.target.value = '';
    drawList(listId, arr, key);
  });
  const drawMap = () => {
    const q = f('site').value || f('client').value;
    const a = $('#map-link', el);
    a.style.visibility = q ? 'visible' : 'hidden';
    a.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  };
  drawPeople();
  drawList('#bring', e.bring, 'packed');
  drawList('#check', e.checklist, 'done');
  drawMap();
  addOnEnter('#bring-add', e.bring, '#bring', 'packed');
  addOnEnter('#check-add', e.checklist, '#check', 'done');
  ['date', 'start', 'end', 'allDay'].forEach((n) => f(n).addEventListener('change', drawPeople));
  f('manpowerRequired').addEventListener('input', drawCount);
  $$('[data-step]', el).forEach((b) => (b.onclick = () => ((f('manpowerRequired').value = Math.max(0, (Number(f('manpowerRequired').value) || 0) + Number(b.dataset.step))), drawCount())));
  $$('#status-seg button', el).forEach((b) => (b.onclick = () => {
    status = b.dataset.st;
    $$('#status-seg button', el).forEach((x) => x.classList.toggle('on', x === b));
  }));
  f('client').addEventListener('change', () => {
    const c = findClient(f('client').value);
    if (c) {
      f('client').value = c.name;
      if (c.address && !f('site').value.includes(c.address)) f('site').value = [f('site').value, c.address].filter(Boolean).join(' · ');
      if (!f('title').value) f('title').value = `${c.short || c.name} – `;
    }
    drawMap();
  });
  f('site').addEventListener('input', drawMap);
  f('title').addEventListener('change', () => {
    if (isNew && e.type === 'job') f('type').value = inferType(f('title').value);
    if (!f('client').value) {
      const c = findClient(f('title').value.split(/\s+[–-]\s+/)[0]);
      if (c) (f('client').value = c.name), f('client').dispatchEvent(new Event('change'));
    }
  });
  $('#bring-ai', el).onclick = () => {
    const cur = read();
    for (const item of suggestItems(`${cur.title} ${cur.type} ${cur.notes}`)) if (!e.bring.some((b) => b.item === item)) e.bring.push({ item, packed: false });
    drawList('#bring', e.bring, 'packed');
  };
  $('#check-std', el).onclick = () => {
    for (const item of STANDARD_STEPS) if (!e.checklist.some((c) => c.item === item)) e.checklist.push({ item, done: false });
    drawList('#check', e.checklist, 'done');
  };
  $('#find-crew', el).onclick = () => {
    const cur = read();
    const need = Math.max(cur.manpowerRequired, 1) - cur.assignees.length;
    if (need <= 0) return toast('Crew is already complete');
    const free = S.staff.filter((s) => s.active !== false && s.department !== 'Staff Desk' && !cur.assignees.includes(s.id) && isFree(s.id, cur.date, cur.allDay ? '00:00' : cur.start, cur.allDay ? '23:59' : cur.end, S.events, e.id))
      .sort((a, b) => staffHours(a.id, S.events, weekStart(cur.date), addDays(weekStart(cur.date), 6)) - staffHours(b.id, S.events, weekStart(cur.date), addDays(weekStart(cur.date), 6)));
    e.assignees = [...cur.assignees, ...free.slice(0, need).map((s) => s.id)];
    drawPeople();
    toast(free.length >= need ? `Added ${need} free ${need === 1 ? 'person' : 'people'}` : `Only ${free.length} free at that time; ${need - free.length} still missing`);
  };
  $('#ev-wa', el).onclick = () => {
    const cur = read();
    window.open(`https://wa.me/?text=${encodeURIComponent(jobMessage(cur))}`, '_blank', 'noopener');
  };

  $('#ev-save', el).onclick = (btn) => busy(btn.currentTarget, async () => {
    const out = read();
    if (!out.title) return toast('Give the job a title');
    if (!out.allDay && out.end <= out.start) return toast('End time must be after start time');
    const wasDone = ev.status === 'done';
    const saved = await save('events', out);
    if (out.requestId && out.status === 'done') {
      const r = S.requests.find((x) => x.id === out.requestId);
      if (r && !['completed', 'closed'].includes(r.status)) await save('requests', { ...r, status: 'completed' });
    }
    if (out.client && !findClient(out.client)) await save('clients', { name: out.client, short: '', aliases: [], address: out.site, contact: '', phone: '', notes: '' });
    const clash = out.assignees.filter((sid) => !isFree(sid, out.date, out.allDay ? '00:00' : out.start, out.allDay ? '23:59' : out.end, S.events, saved.id));
    close();
    await reload();
    if (out.status === 'done' && !wasDone) celebrate();
    toast(clash.length ? `Saved, but ${clash.map(staffName).join(', ')} is double-booked` : 'Saved ✓');
  });
  if (!isNew) {
    $('#ev-del', el).onclick = async () => confirm('Delete this job?') && (await del('events', e.id), close(), reload());
    $('#ev-dup', el).onclick = () => { const { id, createdAt, updatedAt, ...copy } = read(); openEvent({ ...copy, status: 'scheduled' }); };
    $('#ev-delay', el).onclick = () => openDelayForm(read());
  }
  setTimeout(() => f('title').focus(), 50);
}

// ======================================================================
// All jobs
// ======================================================================
function jobs(el) {
  const f = ui.jobFilter;
  const t = today();
  let list = S.events.filter((e) => e.type !== 'break');
  if (f.status === 'open') list = list.filter((e) => ['scheduled', 'in_progress', 'delayed'].includes(e.status) && e.date >= addDays(t, -7));
  else if (f.status) list = list.filter((e) => e.status === f.status);
  if (f.staff) list = list.filter((e) => (e.assignees || []).includes(f.staff));
  if (f.q) list = list.filter((e) => `${e.title} ${e.client} ${e.site} ${e.notes}`.toLowerCase().includes(f.q.toLowerCase()));
  list.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));

  el.innerHTML = `
    <div class="page-head"><div><h1>All jobs</h1><div class="muted">${list.length} shown</div></div>
      <div class="row"><input id="jq" placeholder="Search client, site, title…" value="${h(f.q)}" style="width:240px">
      <select id="js" style="width:auto"><option value="open" ${f.status === 'open' ? 'selected' : ''}>Open (recent & upcoming)</option><option value="" ${f.status === '' ? 'selected' : ''}>All statuses</option>${opt(EVENT_STATUSES, f.status)}</select>
      <select id="jp" style="width:auto"><option value="">Everyone</option>${opt(S.staff.map((s) => s.id), f.staff, S.staff.map((s) => s.name))}</select></div></div>
    ${list.length ? `<table class="list"><thead><tr><th>Date</th><th>Time</th><th>Job</th><th>Crew</th><th>Bring</th><th>Status</th></tr></thead><tbody>
      ${list.map((e) => `<tr class="click" data-ev="${e.id}"><td>${prettyDate(e.date)}</td><td>${when(e)} ${isOvertime(e) ? '<span class="tag ot">OT</span>' : ''}</td>
        <td><b>${h(e.title)}</b>${e.client ? `<br><span class="muted small">${h(e.client)}${e.site ? ' · ' + h(e.site) : ''}</span>` : ''}</td>
        <td>${avatars(e.assignees)}${(e.manpowerRequired || 0) > (e.assignees || []).length ? ` <span class="tag ot">needs ${e.manpowerRequired}</span>` : ''}</td>
        <td class="small">${(e.bring || []).length ? `${(e.bring || []).filter((b) => b.packed).length}/${e.bring.length} packed` : '<span class="muted">—</span>'}</td><td>${statusTag(e.status)}</td></tr>`).join('')}
    </tbody></table>` : '<div class="empty">No jobs match.</div>'}`;
  $('#jq').oninput = (e) => { f.q = e.target.value; clearTimeout(ui.qt); ui.qt = setTimeout(() => { render(); $('#jq').focus(); $('#jq').setSelectionRange(f.q.length, f.q.length); }, 250); };
  $('#js').onchange = (e) => ((f.status = e.target.value), render());
  $('#jp').onchange = (e) => ((f.staff = e.target.value), render());
  $$('tr[data-ev]', el).forEach((r) => (r.onclick = () => openEvent(S.events.find((x) => x.id === r.dataset.ev))));
}

// ======================================================================
// Staff Desk: client calls -> AI scheduling
// ======================================================================
function desk(el) {
  const open = ui.deskFilter === 'open';
  const list = S.requests.filter((r) => !open || !['completed', 'closed'].includes(r.status)).sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || String(b.receivedAt).localeCompare(String(a.receivedAt)));
  el.innerHTML = `
    <div class="page-head"><div><h1>Staff Desk calls</h1><div class="muted">Log a client call, then let the AI pick the date, crew and what to bring.</div></div>
      <div class="row"><select id="df" style="width:auto"><option value="open">Open</option><option value="all" ${!open ? 'selected' : ''}>All</option></select><button class="btn primary" id="new-call">+ Log client call</button></div></div>
    ${list.length ? `<table class="list"><thead><tr><th>Received</th><th>Client</th><th>Product / problem</th><th>Priority</th><th>Crew</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map((r) => {
        const evs = (r.eventIds || []).map((id) => S.events.find((e) => e.id === id)).filter(Boolean);
        return `<tr class="click" data-req="${r.id}"><td class="small">${h((r.receivedAt || '').slice(0, 10))}<br><span class="muted">${h(r.receivedBy || '')}</span></td>
        <td><b>${h(r.client)}</b><br><span class="muted small">${h(r.contactName || '')} ${h(r.contactPhone || '')}</span></td>
        <td><b>${h(r.product)}</b><br><span class="small">${h(r.issue)}</span>${evs.length ? `<br><span class="small muted">Booked: ${evs.map((e) => `${prettyDate(e.date)} ${e.start}`).join(', ')}</span>` : ''}</td>
        <td class="prio-${r.priority}">${h(r.priority)}</td><td>${h(r.manpowerNeeded || 1)} × ${h(r.estimatedHours || 4)}h</td><td>${statusTag(r.status)}</td>
        <td>${['new', 'rework'].includes(r.status) ? `<button class="btn ai small" data-plan="${r.id}" data-busy="Planning…">✦ Schedule</button>` : ''}</td></tr>`;
      }).join('')}</tbody></table>` : '<div class="empty">No open client calls. Use “+ Log client call” when the Staff Desk receives one.</div>'}`;
  $('#df').onchange = (e) => ((ui.deskFilter = e.target.value), render());
  $('#new-call').onclick = () => openRequest();
  $$('tr[data-req]', el).forEach((r) => (r.onclick = (e) => !e.target.closest('[data-plan]') && openRequest(S.requests.find((x) => x.id === r.dataset.req))));
  $$('[data-plan]', el).forEach((b) => (b.onclick = () => planRequestFlow(b.dataset.plan, b)));
}

function openRequest(r = {}) {
  const isNew = !r.id;
  const x = { client: '', contactName: '', contactPhone: '', site: '', product: '', issue: '', priority: 'normal', preferredDate: '', manpowerNeeded: 1, estimatedHours: 3, department: 'Maintenance', skills: [], status: 'new', receivedBy: localStorage.getItem('me') || '', ...r };
  const { el, close } = modal({
    title: isNew ? 'Log client call' : `Client call · ${h(x.client)}`,
    body: `
      <div class="grid2"><div class="field"><label>Client / company</label><input name="client" value="${h(x.client)}"></div><div class="field"><label>Site / address</label><input name="site" value="${h(x.site)}"></div></div>
      <div class="grid2"><div class="field"><label>Contact person</label><input name="contactName" value="${h(x.contactName)}"></div><div class="field"><label>Phone</label><input name="contactPhone" value="${h(x.contactPhone)}"></div></div>
      <div class="field"><label>Product / equipment to fix</label><input name="product" value="${h(x.product)}" placeholder="e.g. Sensor gantry at entrance"></div>
      <div class="field"><label>Problem described by the client</label><textarea name="issue">${h(x.issue)}</textarea></div>
      <div class="grid3">
        <div class="field"><label>Priority</label><select name="priority">${opt(PRIORITIES, x.priority)}</select></div>
        <div class="field"><label>Client's preferred date</label><input type="date" name="preferredDate" value="${h(x.preferredDate)}"></div>
        <div class="field"><label>Department</label><select name="department">${opt(DEPARTMENTS.filter((d) => d !== 'Staff Desk'), x.department)}</select></div>
      </div>
      <div class="grid3">
        <div class="field"><label>People needed</label><input type="number" min="1" name="manpowerNeeded" value="${h(x.manpowerNeeded)}"></div>
        <div class="field"><label>Estimated hours</label><input type="number" min="0.5" step="0.5" name="estimatedHours" value="${h(x.estimatedHours)}"></div>
        <div class="field"><label>Skills needed (comma separated)</label><input name="skills" value="${h((x.skills || []).join(', '))}" placeholder="electrical, carpentry"></div>
      </div>
      <div class="grid2"><div class="field"><label>Call taken by</label><input name="receivedBy" value="${h(x.receivedBy)}"></div><div class="field"><label>Status</label><select name="status">${opt(REQUEST_STATUSES, x.status)}</select></div></div>`,
    footer: `${!isNew ? '<button class="btn danger" id="rq-del">Delete</button>' : ''}<span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn" id="rq-save">Save</button><button class="btn ai" id="rq-plan" data-busy="Planning…">Save &amp; ✦ schedule</button>`,
  });
  const read = () => {
    const o = { ...x };
    for (const n of ['client', 'contactName', 'contactPhone', 'site', 'product', 'issue', 'priority', 'preferredDate', 'department', 'receivedBy', 'status']) o[n] = $(`[name="${n}"]`, el).value.trim();
    o.manpowerNeeded = Number($('[name="manpowerNeeded"]', el).value) || 1;
    o.estimatedHours = Number($('[name="estimatedHours"]', el).value) || 3;
    o.skills = $('[name="skills"]', el).value.split(',').map((s) => s.trim()).filter(Boolean);
    if (!o.receivedAt) o.receivedAt = new Date().toISOString();
    return o;
  };
  const doSave = async () => {
    const o = read();
    if (!o.client || !(o.product || o.issue)) throw new Error('Fill in the client and the product/problem');
    if (o.receivedBy) localStorage.setItem('me', o.receivedBy);
    const saved = await save('requests', o);
    await reload();
    return saved;
  };
  $('#rq-save', el).onclick = (e) => busy(e.currentTarget, async () => (await doSave(), close(), toast('Call logged')));
  $('#rq-plan', el).onclick = (e) => busy(e.currentTarget, async () => { const saved = await doSave(); close(); await planRequestFlow(saved.id); });
  if (!isNew) $('#rq-del', el).onclick = async () => confirm('Delete this call?') && (await del('requests', x.id), close(), reload());
}

async function planRequestFlow(id, btn) {
  const run = async () => {
    const r = S.requests.find((x) => x.id === id);
    const plan = await api(`/api/ai/plan-request/${id}`, { body: { today: today() } });
    showPlan(r, plan);
  };
  return btn ? busy(btn, run) : run().catch((e) => toast(e.message));
}

function showPlan(r, plan) {
  let pick = { date: plan.date, start: plan.start, end: plan.end, assignees: plan.assignees };
  const bring = [...plan.bring];
  const { el, close } = modal({
    title: `✦ Suggested schedule · ${h(r.client)}`,
    wide: true,
    body: `
      <div class="ai-box"><div class="row"><b>${h(plan.title)}</b><span class="spacer"></span><span class="src">${plan.source === 'claude' ? 'by Claude' : 'built-in scheduler'}</span></div>
        <p style="margin:8px 0">${h(plan.reasoning)}</p>
        ${plan.warning ? `<div class="warn-line">⚠️ ${h(plan.warning)}</div>` : ''}
        ${plan.risks?.length ? `<h3>Watch out for</h3><ul class="tight">${plan.risks.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}
      </div>
      <div class="grid2">
        <div><h3>When &amp; who</h3><div id="opts"></div>
          <div class="grid3" style="margin-top:8px"><div class="field"><label>Date</label><input type="date" id="p-date"></div><div class="field"><label>Start</label><input type="time" id="p-start"></div><div class="field"><label>End</label><input type="time" id="p-end"></div></div>
          <div class="people" id="p-people"></div></div>
        <div><h3>Bring</h3><div class="checklist" id="p-bring"></div>
          <h3 style="margin-top:12px">Completion checklist</h3><ul class="tight">${plan.checklist.map((c) => `<li>${h(c)}</li>`).join('')}</ul></div>
      </div>`,
    footer: `<span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn primary" id="p-ok">Book this job</button>`,
  });
  const choices = [{ ...pick, notes: 'Recommended' }, ...(plan.options || []).filter((o) => !(o.date === pick.date && o.start === pick.start))].slice(0, 5);
  const draw = () => {
    $('#opts', el).innerHTML = choices.map((o, i) => `<div class="option ${o.date === pick.date && o.start === pick.start && o.end === pick.end ? 'sel' : ''}" data-i="${i}"><b>${prettyDate(o.date)} ${o.start}–${o.end}</b> · ${names(o.assignees)}${i === 0 ? ' <span class="tag">recommended</span>' : ''}</div>`).join('');
    $$('.option', el).forEach((n) => (n.onclick = () => ((pick = { ...choices[n.dataset.i] }), draw())));
    $('#p-date', el).value = pick.date;
    $('#p-start', el).value = pick.start;
    $('#p-end', el).value = pick.end;
    $('#p-people', el).innerHTML = S.staff.filter((s) => s.active !== false).map((s) => {
      const busyNow = !isFree(s.id, pick.date, pick.start, pick.end, S.events);
      return `<label class="${busyNow ? 'busy' : ''}"><input type="checkbox" value="${s.id}" ${pick.assignees.includes(s.id) ? 'checked' : ''}> ${h(s.name)}</label>`;
    }).join('');
    $$('#p-people input', el).forEach((c) => (c.onchange = () => (pick.assignees = $$('#p-people input:checked', el).map((i) => i.value))));
  };
  ['date', 'start', 'end'].forEach((k) => $(`#p-${k}`, el).addEventListener('change', (e) => ((pick[k] = e.target.value), draw())));
  $('#p-bring', el).innerHTML = bring.map((b) => `<div class="item"><span>${h(b)}</span></div>`).join('');
  draw();
  $('#p-ok', el).onclick = (e) => busy(e.currentTarget, async () => {
    await api(`/api/requests/${r.id}/schedule`, { body: { ...pick, title: plan.title, bring, checklist: plan.checklist, reasoning: plan.reasoning, department: r.department } });
    close();
    await reload();
    toast(`Booked for ${prettyDate(pick.date)} ${pick.start}`);
  });
}

// ======================================================================
// Delays & rework
// ======================================================================
function openDelayForm(ev) {
  const { el, close } = modal({
    title: 'Report delay / rework',
    body: `<p class="muted" style="margin-top:0">${ev ? `<b>${h(ev.title)}</b> · ${prettyDate(ev.date)} ${when(ev)} · ${names(ev.assignees)}` : ''}</p>
      <div class="field"><label>What happened?</label><select name="reason">${opt(DELAY_REASONS, DELAY_REASONS[0])}</select></div>
      <div class="field"><label>Details (what was not done properly, what was missing, client feedback…)</label><textarea name="description"></textarea></div>
      <div class="grid2"><div class="field"><label>Hours lost (estimate)</label><input type="number" min="0" step="0.5" name="hoursLost" value="2"></div><div class="field"><label>Reported by</label><input name="reportedBy" value="${h(localStorage.getItem('me') || '')}"></div></div>`,
    footer: `<span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn ai" id="d-ok" data-busy="Planning recovery…">Report &amp; ✦ plan recovery</button>`,
  });
  $('#d-ok', el).onclick = (e) => busy(e.currentTarget, async () => {
    const body = { eventId: ev?.id, reason: $('[name="reason"]', el).value, description: $('[name="description"]', el).value, hoursLost: $('[name="hoursLost"]', el).value, reportedBy: $('[name="reportedBy"]', el).value };
    const d = await api('/api/delays', { body });
    close();
    await reload();
    await delayPlanFlow(d.id);
  });
}

async function delayPlanFlow(id, btn) {
  const run = async () => {
    const d = S.delays.find((x) => x.id === id);
    const plan = await api(`/api/ai/delay-plan/${id}`, { body: { today: today() } });
    const res = plan.reschedule;
    const { el, close } = modal({
      title: '✦ Recovery plan',
      wide: true,
      body: `<div class="ai-box"><div class="row"><b>${h(plan.summary)}</b><span class="spacer"></span><span class="src">${plan.source === 'claude' ? 'by Claude' : 'built-in scheduler'}</span></div>
          ${plan.warning ? `<div class="warn-line">${h(plan.warning)}</div>` : ''}${plan.pattern ? `<div class="warn-line">🔁 ${h(plan.pattern)}</div>` : ''}
          <p><b>Root cause:</b> ${h(plan.rootCause)}</p></div>
        <div class="grid2"><div>
          <h3>Follow-up visit</h3>${res ? `<div class="grid3"><div class="field"><label>Date</label><input type="date" id="r-date" value="${h(res.date)}"></div><div class="field"><label>Start</label><input type="time" id="r-start" value="${h(res.start)}"></div><div class="field"><label>End</label><input type="time" id="r-end" value="${h(res.end)}"></div></div>
          <div class="people" id="r-people">${S.staff.filter((s) => s.active !== false).map((s) => `<label><input type="checkbox" value="${s.id}" ${res.assignees.includes(s.id) ? 'checked' : ''}> ${h(s.name)}</label>`).join('')}</div>` : '<p class="muted">No follow-up visit needed.</p>'}
          ${plan.knockOn?.length ? `<h3 style="margin-top:12px">Other jobs affected</h3><ul class="tight">${plan.knockOn.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}
          ${plan.extraItems?.length ? `<h3>Add to bring list</h3><ul class="tight">${plan.extraItems.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}
        </div><div>
          <h3>Fix it now</h3><ul class="tight">${plan.correctiveActions.map((x) => `<li>${h(x)}</li>`).join('')}</ul>
          <h3>Stop it happening again</h3><ul class="tight">${plan.preventiveActions.map((x) => `<li>${h(x)}</li>`).join('')}</ul>
        </div></div>`,
      footer: `<span class="spacer"></span><button class="btn" data-close>Later</button><button class="btn primary" id="r-ok">${res ? 'Book follow-up &amp; close delay' : 'Close delay'}</button>`,
    });
    $('#r-ok', el).onclick = (e) => busy(e.currentTarget, async () => {
      const reschedule = res ? { date: $('#r-date', el).value, start: $('#r-start', el).value, end: $('#r-end', el).value, assignees: $$('#r-people input:checked', el).map((i) => i.value) } : null;
      await api(`/api/delays/${d.id}/apply`, { body: { reschedule, extraItems: plan.extraItems || [], preventiveActions: plan.preventiveActions } });
      close();
      await reload();
      toast(res ? 'Follow-up booked' : 'Delay closed');
    });
  };
  return btn ? busy(btn, run) : run().catch((e) => toast(e.message));
}

function delays(el) {
  const list = [...S.delays].sort((a, b) => String(b.reportedAt).localeCompare(String(a.reportedAt)));
  const byReason = DELAY_REASONS.map((r) => ({ r, n: list.filter((d) => d.reason === r).length, h: list.filter((d) => d.reason === r).reduce((s, d) => s + (d.hoursLost || 0), 0) })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  const max = Math.max(1, ...byReason.map((x) => x.n));
  const byStaff = S.staff.map((s) => ({ s, n: list.filter((d) => (d.staffIds || []).includes(s.id)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  const byClient = Object.entries(list.reduce((m, d) => ((m[d.client || '—'] = (m[d.client || '—'] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  const hours = list.reduce((s, d) => s + (d.hoursLost || 0), 0);

  el.innerHTML = `
    <div class="page-head"><div><h1>Delays &amp; rework</h1><div class="muted">Every delay is logged, gets a recovery plan, and feeds the patterns below so the same problem does not repeat.</div></div>
      <button class="btn primary" id="d-new">+ Report delay</button></div>
    <div class="cards">
      <div class="card stat"><div class="num">${list.filter((d) => !d.resolved).length}</div><div class="lbl">open</div></div>
      <div class="card stat"><div class="num">${list.length}</div><div class="lbl">total reported</div></div>
      <div class="card stat"><div class="num">${hours.toFixed(1)}h</div><div class="lbl">hours lost</div></div>
      <div class="card stat"><div class="num">${list.filter((d) => /rework|not done properly/i.test(d.reason)).length}</div><div class="lbl">rework (job not done properly)</div></div>
    </div>
    ${list.length ? `<div class="two-col" style="margin-bottom:16px">
      <div class="card"><h2>Why jobs get delayed</h2>${byReason.map((x) => `<div style="margin-bottom:8px"><div class="row"><span>${h(x.r)}</span><span class="spacer"></span><b>${x.n}</b><span class="muted small">${x.h.toFixed(1)}h</span></div><div class="bar"><span style="width:${(x.n / max) * 100}%"></span></div></div>`).join('')}</div>
      <div class="card"><h2>By crew member</h2>${byStaff.map((x) => `<div class="row"><span>${h(x.s.name)}</span><span class="spacer"></span><b>${x.n}</b></div>`).join('') || '<span class="muted">—</span>'}
        <h2 style="margin-top:14px">By client</h2>${byClient.map(([c, n]) => `<div class="row"><span>${h(c)}</span><span class="spacer"></span><b>${n}</b></div>`).join('')}</div></div>
    <table class="list"><thead><tr><th>Reported</th><th>Job</th><th>Reason</th><th>Hours lost</th><th>Follow-up</th><th></th></tr></thead><tbody>
      ${list.map((d) => {
        const ev = S.events.find((e) => e.id === d.eventId);
        const fu = S.events.find((e) => e.id === d.followUpEventId);
        return `<tr><td class="small">${h((d.reportedAt || '').slice(0, 10))}<br><span class="muted">${h(d.reportedBy || '')}</span></td><td>${ev ? `<a href="#" data-ev="${ev.id}">${h(ev.title)}</a><br><span class="muted small">${prettyDate(ev.date)} · ${names(ev.assignees)}</span>` : h(d.client || '—')}</td>
          <td><b>${h(d.reason)}</b><br><span class="small">${h(d.description)}</span></td><td>${h(d.hoursLost || 0)}</td>
          <td class="small">${fu ? `<a href="#" data-ev="${fu.id}">${prettyDate(fu.date)} ${fu.start}</a>` : d.resolved ? 'closed' : '<span class="status delayed">open</span>'}</td>
          <td>${!d.resolved ? `<button class="btn ai small" data-plan="${d.id}" data-busy="Planning…">✦ Plan</button>` : ''}</td></tr>`;
      }).join('')}</tbody></table>` : '<div class="empty">No delays reported. Open a job and use “Report delay / rework” when something goes wrong.</div>'}`;
  $('#d-new').onclick = () => pickJobThen(openDelayForm);
  $$('[data-ev]', el).forEach((a) => (a.onclick = (e) => (e.preventDefault(), openEvent(S.events.find((x) => x.id === a.dataset.ev)))));
  $$('[data-plan]', el).forEach((b) => (b.onclick = () => delayPlanFlow(b.dataset.plan, b)));
}

function pickJobThen(fn) {
  const t = today();
  const recent = S.events.filter((e) => e.date >= addDays(t, -21) && e.date <= addDays(t, 7) && !['break', 'leave', 'travel'].includes(e.type)).sort((a, b) => (b.date + b.start).localeCompare(a.date + a.start));
  const { el, close } = modal({
    title: 'Which job was delayed?',
    body: `<input id="pj-q" placeholder="Search…" style="margin-bottom:8px"><div id="pj-list" style="max-height:420px;overflow:auto"></div>`,
  });
  const draw = (q = '') => {
    $('#pj-list', el).innerHTML = recent.filter((e) => `${e.title} ${e.client}`.toLowerCase().includes(q.toLowerCase())).map((e) => `<div class="option" data-id="${e.id}"><b>${h(e.title)}</b> · ${prettyDate(e.date)} ${when(e)} · ${names(e.assignees)}</div>`).join('') || '<div class="muted">No recent jobs</div>';
    $$('.option', el).forEach((o) => (o.onclick = () => (close(), fn(S.events.find((x) => x.id === o.dataset.id)))));
  };
  $('#pj-q', el).oninput = (e) => draw(e.target.value);
  draw();
}

// ======================================================================
// Team
// ======================================================================
function team(el) {
  const t = today();
  const ws = weekStart(t);
  el.innerHTML = `
    <div class="page-head"><div><h1>Team</h1><div class="muted">Departments and skills help the AI pick the right crew.</div></div><button class="btn primary" id="s-new">+ Add person</button></div>
    ${S.staff.length ? `<table class="list"><thead><tr><th>Name</th><th>Department</th><th>Skills</th><th>Phone</th><th>This week</th><th>Next week</th><th>Delays</th></tr></thead><tbody>
      ${[...S.staff].sort((a, b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name)).map((s) => `<tr class="click" data-s="${s.id}"><td><b>${h(s.name)}</b>${s.active === false ? ' <span class="tag">inactive</span>' : ''}</td><td><span class="tag ${h(s.department)}">${h(s.department)}</span></td>
        <td class="small">${h((s.skills || []).join(', ')) || '<span class="muted">—</span>'}</td><td>${h(s.phone || '')}</td>
        <td>${staffHours(s.id, S.events, ws, addDays(ws, 6)).toFixed(1)}h</td><td>${staffHours(s.id, S.events, addDays(ws, 7), addDays(ws, 13)).toFixed(1)}h</td>
        <td>${S.delays.filter((d) => (d.staffIds || []).includes(s.id)).length}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No team members yet.</div>'}`;
  $('#s-new').onclick = () => openStaff();
  $$('tr[data-s]', el).forEach((r) => (r.onclick = () => openStaff(S.staff.find((x) => x.id === r.dataset.s))));
}

function openStaff(s = {}) {
  const x = { name: '', department: 'Maintenance', skills: [], phone: '', active: true, ...s };
  const { el, close } = modal({
    title: s.id ? `Edit ${h(x.name)}` : 'Add person',
    body: `<div class="grid2"><div class="field"><label>Name</label><input name="name" value="${h(x.name)}"></div><div class="field"><label>Department</label><select name="department">${opt(DEPARTMENTS, x.department)}</select></div></div>
      <div class="field"><label>Skills (comma separated)</label><input name="skills" value="${h((x.skills || []).join(', '))}" placeholder="electrical, acrylic installation, lorry driving, sensors"></div>
      <div class="grid2"><div class="field"><label>Phone</label><input name="phone" value="${h(x.phone)}"></div><div class="field"><label>&nbsp;</label><label class="row" style="color:var(--ink)"><input type="checkbox" name="active" ${x.active !== false ? 'checked' : ''} style="width:auto"> Active (can be scheduled)</label></div></div>`,
    footer: `${s.id ? '<button class="btn danger" id="s-del">Remove</button>' : ''}<span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn primary" id="s-ok">Save</button>`,
  });
  $('#s-ok', el).onclick = (e) => busy(e.currentTarget, async () => {
    const o = { ...x, name: $('[name="name"]', el).value.trim(), department: $('[name="department"]', el).value, phone: $('[name="phone"]', el).value.trim(), active: $('[name="active"]', el).checked, skills: $('[name="skills"]', el).value.split(',').map((v) => v.trim()).filter(Boolean) };
    if (!o.name) return toast('Enter a name');
    await save('staff', o);
    close();
    reload();
  });
  if (s.id) $('#s-del', el).onclick = async () => confirm(`Remove ${x.name}? They will be taken off all jobs.`) && (await del('staff', x.id), close(), reload());
}

// ======================================================================
// Notes
// ======================================================================
function notes(el) {
  const list = [...S.notes].sort((a, b) => Number(a.done) - Number(b.done));
  el.innerHTML = `
    <div class="page-head"><div><h1>Notes &amp; to-do</h1><div class="muted">Loose items from the schedule. Turn one into a job when it has a day and people.</div></div></div>
    <div class="card" style="margin-bottom:12px"><form id="n-form" class="row"><input id="n-text" placeholder="e.g. Ah Wea to purchase marble on Wednesday if necessary"><button class="btn primary">Add</button></form></div>
    ${list.length ? `<div class="checklist">${list.map((n) => `<div class="item ${n.done ? 'done' : ''}" style="padding:8px 10px;background:var(--panel);border:1px solid var(--line)"><input type="checkbox" data-done="${n.id}" ${n.done ? 'checked' : ''}><span>${h(n.text)}</span>
      ${!n.done ? `<button class="btn small ai" data-job="${n.id}" data-busy="Reading…">✦ Make job</button>` : ''}<button class="x" data-del="${n.id}" style="font-size:14px">✕</button></div>`).join('')}</div>` : '<div class="empty">No notes.</div>'}`;
  $('#n-form').onsubmit = async (e) => {
    e.preventDefault();
    const text = $('#n-text').value.trim();
    if (!text) return;
    await save('notes', { text, done: false });
    reload();
  };
  $$('[data-done]', el).forEach((c) => (c.onchange = async () => (await save('notes', { ...S.notes.find((n) => n.id === c.dataset.done), done: c.checked }), reload())));
  $$('[data-del]', el).forEach((b) => (b.onclick = async () => (await del('notes', b.dataset.del), reload())));
  $$('[data-job]', el).forEach((b) => (b.onclick = () => busy(b, async () => {
    const n = S.notes.find((x) => x.id === b.dataset.job);
    const out = await api('/api/ai/command', { body: { text: n.text, today: today(), nowMin: nowMinutes() } });
    openEvent({ ...out.event, notes: n.text }, { hints: out.hints, unknownPeople: out.unknownPeople, fromText: true });
  })));
}

// ======================================================================
// Ask the AI
// ======================================================================
function ask(el) {
  ui.chat ||= [];
  el.innerHTML = `
    <div class="page-head"><div><h1>Ask the AI</h1><div class="muted">Ask anything about the schedule. Examples below.</div></div></div>
    <div class="row" style="margin-bottom:12px">${['Who is free tomorrow?', 'Which jobs this week are overtime?', 'Is anyone double-booked?', 'Who has the most work next week and how can we balance it?', 'What keeps causing delays and what should we change?'].map((q) => `<button class="btn small" data-q="${h(q)}">${h(q)}</button>`).join('')}</div>
    <div id="chat">${ui.chat.map((m) => `<div class="card" style="margin-bottom:8px;${m.role === 'user' ? 'background:#f8f9fc' : ''}"><div class="muted small">${m.role === 'user' ? 'You' : `AI · ${m.source === 'claude' ? 'Claude' : 'built-in'}`}</div><pre class="answer">${h(m.text)}</pre></div>`).join('')}</div>
    <form id="ask-form" class="row"><input id="ask-q" placeholder="Type a question…"><button class="btn ai" id="ask-btn" data-busy="Thinking…">Ask</button></form>`;
  const go = (q) => busy($('#ask-btn'), async () => {
    if (!q.trim()) return;
    ui.chat.push({ role: 'user', text: q });
    const a = await api('/api/ai/ask', { body: { question: q, today: today() } });
    ui.chat.push({ role: 'ai', text: a.answer + (a.warning ? `\n\n(${a.warning})` : ''), source: a.source });
    render();
    $('#ask-q').focus();
  });
  $('#ask-form').onsubmit = (e) => (e.preventDefault(), go($('#ask-q').value));
  $$('[data-q]', el).forEach((b) => (b.onclick = () => go(b.dataset.q)));
}

// ======================================================================
// Import / backup
// ======================================================================
function settings(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Import / backup</h1></div></div>
    <div class="two-col">
      <div class="card"><h2>Import the Excel schedule</h2>
        <p class="muted">Use the “Daily schedule” template: one sheet per person named <b>Daily schedule - Name</b>, start date in C2, 30-minute time slots in column B. Other sheets (like Sheet2) are imported as notes.</p>
        <input type="file" id="x-file" accept=".xlsx">
        <div class="row" style="margin-top:10px"><label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="mode" value="merge" checked style="width:auto"> Merge (re-importing updates the same entries)</label>
          <label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="mode" value="replace" style="width:auto"> Replace everything</label></div>
        <button class="btn primary" id="x-go" style="margin-top:10px" data-busy="Importing…">Import</button></div>
      <div class="card"><h2>Backup</h2><p class="muted">Download everything as a JSON file, or restore from one.</p>
        <a class="btn" href="/api/export">Download backup</a>
        <div style="margin-top:12px"><input type="file" id="r-file" accept=".json"><button class="btn" id="r-go" style="margin-top:8px">Restore backup</button></div></div>
    </div>`;
  $('#x-go').onclick = (e) => busy(e.currentTarget, async () => {
    const file = $('#x-file').files[0];
    if (!file) return toast('Choose the .xlsx file first');
    const mode = $('[name="mode"]:checked').value;
    if (mode === 'replace' && !confirm('Replace all jobs, people and notes with the Excel file?')) return;
    const out = await api(`/api/import?mode=${mode}`, { raw: true, body: await file.arrayBuffer() });
    await reload();
    toast(`Imported ${out.events} bookings, ${out.notes} notes${out.newStaff.length ? `, new: ${out.newStaff.join(', ')}` : ''}`);
  });
  $('#r-go').onclick = async () => {
    const file = $('#r-file').files[0];
    if (!file || !confirm('Replace everything with this backup?')) return;
    try {
      await api('/api/restore', { body: JSON.parse(await file.text()) });
      await reload();
      toast('Restored');
    } catch (e) {
      toast(e.message);
    }
  };
}

// ---------- top bar ----------
// ======================================================================
// Clients & sites
// ======================================================================
function clients(el) {
  const q = (ui.clientQ || '').toLowerCase();
  const list = [...S.clients].filter((c) => !q || `${c.name} ${c.short} ${(c.aliases || []).join(' ')} ${c.address}`.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
  const t = today();
  el.innerHTML = `
    <div class="page-head"><div><h1>Clients &amp; sites</h1><div class="muted">When a message mentions a client (or its short name, like “RWS”), the job gets its name and address automatically.</div></div>
      <div class="row"><input id="cq" placeholder="🔎 Search clients" value="${h(ui.clientQ || '')}" style="width:220px"><button class="btn primary" id="c-new">+ Add client</button></div></div>
    ${list.length ? `<div class="client-grid">${list.map((c) => {
      const jobs = S.events.filter((e) => e.client === c.name);
      const upcoming = jobs.filter((e) => e.date >= t && e.status !== 'cancelled').sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
      const delaysN = S.delays.filter((d) => d.client === c.name).length;
      return `<div class="card client" data-c="${c.id}" style="--cc:${clientColor(c.name)}">
        <div class="row"><span class="logo-c">${h((c.short || c.name).slice(0, 3).toUpperCase())}</span><div style="min-width:0"><b>${h(c.name)}</b><div class="muted small">${h([...new Map([c.short, ...(c.aliases || [])].filter((a) => a && a.toLowerCase() !== c.name.toLowerCase()).map((a) => [a.toLowerCase(), a])).values()].slice(0, 3).join(' · '))}</div></div></div>
        <div class="small" style="margin-top:8px">${c.address ? `📍 ${h(c.address)}` : '<span class="muted">📍 No address yet. Click to add.</span>'}</div>
        ${c.contact || c.phone ? `<div class="small">👤 ${h(c.contact || '')} ${h(c.phone || '')}</div>` : ''}
        <div class="row small" style="margin-top:10px"><span class="pill">${jobs.length} jobs</span>${upcoming.length ? `<span class="pill blue">next: ${prettyDate(upcoming[0].date)}</span>` : ''}${delaysN ? `<span class="pill red">${delaysN} delays</span>` : ''}</div>
      </div>`;
    }).join('')}</div>` : '<div class="empty">No clients yet.</div>'}`;
  $('#cq').oninput = (e) => { ui.clientQ = e.target.value; clearTimeout(ui.cqt); ui.cqt = setTimeout(() => { render(); $('#cq').focus(); $('#cq').setSelectionRange(ui.clientQ.length, ui.clientQ.length); }, 200); };
  $('#c-new').onclick = () => openClient();
  $$('[data-c]', el).forEach((n) => (n.onclick = () => openClient(S.clients.find((c) => c.id === n.dataset.c))));
}

function openClient(c = {}) {
  const x = { name: '', short: '', aliases: [], address: '', contact: '', phone: '', notes: '', ...c };
  const { el, close } = modal({
    title: c.id ? h(x.name) : 'Add client',
    body: `<div class="grid2"><div class="field"><label>Client name</label><input name="name" value="${h(x.name)}" placeholder="Resorts World Sentosa"></div><div class="field"><label>Short name (used in job titles)</label><input name="short" value="${h(x.short)}" placeholder="RWS"></div></div>
      <div class="field"><label>Other names people use (comma separated)</label><input name="aliases" value="${h((x.aliases || []).join(', '))}" placeholder="Resort World, RWS Casino"></div>
      <div class="field"><label>Address <a class="small" id="c-map" target="_blank" rel="noopener" style="float:right">📍 Check on map</a></label><input name="address" value="${h(x.address)}" placeholder="8 Sentosa Gateway, Singapore 098269"></div>
      <div class="grid2"><div class="field"><label>Contact person</label><input name="contact" value="${h(x.contact)}"></div><div class="field"><label>Phone</label><input name="phone" value="${h(x.phone)}"></div></div>
      <div class="field"><label>Notes (access, parking, loading bay, security pass…)</label><textarea name="notes">${h(x.notes)}</textarea></div>`,
    footer: `${c.id ? '<button class="btn danger" id="c-del">Delete</button>' : ''}<span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn primary" id="c-ok">Save</button>`,
  });
  const f = (n) => $(`[name="${n}"]`, el);
  const map = () => ($('#c-map', el).href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(f('address').value || f('name').value)}`);
  map();
  f('address').oninput = map;
  $('#c-ok', el).onclick = (e) => busy(e.currentTarget, async () => {
    const o = { ...x, name: f('name').value.trim(), short: f('short').value.trim(), address: f('address').value.trim(), contact: f('contact').value.trim(), phone: f('phone').value.trim(), notes: f('notes').value, aliases: f('aliases').value.split(',').map((v) => v.trim()).filter(Boolean) };
    if (!o.name) return toast('Enter the client name');
    await save('clients', o);
    close();
    await reload();
    toast('Client saved');
  });
  if (c.id) $('#c-del', el).onclick = async () => confirm(`Delete ${x.name}? Jobs keep their client name.`) && (await del('clients', x.id), close(), reload());
}

// ---------- top bar: type a job in plain words ----------
const nowMinutes = () => new Date().getHours() * 60 + new Date().getMinutes();
function drawPreview() {
  const box = $('#cmd-preview');
  const text = $('#command-input').value.trim();
  if (text.length < 6) return box.classList.remove('show');
  const { event: e, unknownPeople: u, client } = parseJobText(text, { staff: S.staff, clients: S.clients, today: today(), nowMin: nowMinutes() });
  const crew = [...e.assignees.map(staffName), ...u];
  box.innerHTML = `<span class="pv strong">${h(e.title)}</span>
    <span class="pv">📅 ${prettyDate(e.date)}</span><span class="pv">🕘 ${e.start}–${e.end}</span>
    ${client ? `<span class="pv" style="--cc:${clientColor(client.name)}">🏢 ${h(client.name)}</span>` : '<span class="pv warn">🏢 client?</span>'}
    ${e.site ? `<span class="pv">📍 ${h(e.site.split(' · ')[0])}</span>` : ''}
    <span class="pv">👥 ${e.manpowerRequired} needed${crew.length ? ` · ${h(crew.join(', '))}` : ''}</span>
    <span class="muted small">Enter ↵ to open the job</span>`;
  box.classList.add('show');
}
$('#command-input').addEventListener('input', () => {
  clearTimeout(ui.pt);
  ui.pt = setTimeout(drawPreview, 120);
});
$('#command-input').addEventListener('blur', () => setTimeout(() => $('#cmd-preview').classList.remove('show'), 200));
$('#command-input').addEventListener('focus', drawPreview);
$('#command-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#command-input');
  const text = input.value.trim();
  if (!text) return;
  busy($('#command-form button'), async () => {
    const out = await api('/api/ai/command', { body: { text, today: today(), nowMin: nowMinutes() } });
    $('#cmd-preview').classList.remove('show');
    openEvent(out.event, { hints: out.hints, unknownPeople: out.unknownPeople, fromText: true });
    if (out.warning) toast(out.warning);
    input.value = '';
  });
});
$('#btn-new-event').onclick = () => openEvent({ date: today() });
$('#btn-new-call').onclick = () => openRequest();

// ---------- theme & keyboard shortcuts ----------
const applyTheme = (t) => {
  document.documentElement.dataset.theme = t;
  $('#theme-btn').textContent = t === 'dark' ? '☀️' : '🌙';
};
applyTheme(localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#theme-btn').onclick = () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', t);
  applyTheme(t);
};
$('#help-btn').onclick = () => showShortcuts();
function showShortcuts() {
  modal({
    title: 'Keyboard shortcuts',
    body: `<table class="list"><tbody>${[
      ['/', 'Type a job in plain words'], ['N', 'New job'], ['C', 'Log a client call'], ['G then D', 'Dashboard'], ['G then W', 'Week schedule'], ['G then J', 'All jobs'], ['G then K', 'Clients'],
      ['← / →', 'Previous / next week (in Week schedule)'], ['T', 'Jump to this week'], ['Esc', 'Close a window'], ['?', 'This help'],
    ].map(([k, v]) => `<tr><td style="width:130px"><kbd>${k}</kbd></td><td>${v}</td></tr>`).join('')}</tbody></table>`,
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return ($('#modal-root').innerHTML = '') || undefined;
  if (e.target.closest('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey || $('#login-form')) return;
  const view = (location.hash || '#dashboard').slice(1);
  if (ui.g) {
    ui.g = false;
    const map = { d: 'dashboard', w: 'schedule', j: 'jobs', k: 'clients', c: 'desk', t: 'team', n: 'notes' };
    if (map[e.key]) location.hash = `#${map[e.key]}`;
    return;
  }
  if (e.key === '/') (e.preventDefault(), $('#command-input').focus());
  else if (e.key === 'n') openEvent({ date: today() });
  else if (e.key === 'c') openRequest();
  else if (e.key === 'g') (ui.g = true), setTimeout(() => (ui.g = false), 1200);
  else if (e.key === '?') showShortcuts();
  else if (view === 'schedule' && e.key === 'ArrowLeft') (ui.week = addDays(ui.week, -7)), render();
  else if (view === 'schedule' && e.key === 'ArrowRight') (ui.week = addDays(ui.week, 7)), render();
  else if (view === 'schedule' && e.key === 't') (ui.week = weekStart(today())), render();
});

reload().catch((e) => e.message !== 'Please log in' && ($('#view').innerHTML = `<div class="empty">Could not load data: ${h(e.message)}</div>`));
