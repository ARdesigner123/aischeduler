import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findConflicts, findShortages, isOvertime, suggestSlots, suggestItems, weekStart, inferClient, inferType, buildAlerts } from '../public/js/engine.js';

const staff = [
  { id: 'a', name: 'Ah Wea', department: 'Maintenance', skills: ['acrylic'] },
  { id: 'b', name: 'Yong Tack', department: 'Maintenance', skills: ['sensors'] },
  { id: 'c', name: 'Syahmi', department: 'Engineering', skills: [] },
];
const ev = (o) => ({ id: Math.random().toString(36).slice(2), type: 'job', status: 'scheduled', assignees: [], manpowerRequired: 0, ...o });

test('finds double bookings but ignores breaks and cancelled jobs', () => {
  const events = [
    ev({ id: 'x', date: '2026-12-16', start: '09:00', end: '12:00', assignees: ['a'] }),
    ev({ id: 'y', date: '2026-12-16', start: '11:00', end: '13:00', assignees: ['a'] }),
    ev({ id: 'z', date: '2026-12-16', start: '11:00', end: '13:00', assignees: ['a'], status: 'cancelled' }),
    ev({ id: 'l', date: '2026-12-16', start: '11:30', end: '12:00', assignees: ['a'], type: 'break' }),
  ];
  const c = findConflicts(events);
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].a, c[0].b].sort(), ['x', 'y']);
});

test('back-to-back jobs are not a clash', () => {
  const events = [ev({ date: '2026-12-16', start: '09:00', end: '12:00', assignees: ['a'] }), ev({ date: '2026-12-16', start: '12:00', end: '13:00', assignees: ['a'] })];
  assert.equal(findConflicts(events).length, 0);
});

test('manpower shortage (e.g. Sat 5 Dec needs 2 extra people)', () => {
  const s = findShortages([ev({ date: '2026-12-05', start: '10:00', end: '13:30', assignees: ['a', 'b'], manpowerRequired: 4 })]);
  assert.equal(s.length, 1);
  assert.equal(s[0].needed, 4);
});

test('overtime rules match the schedule', () => {
  assert.equal(isOvertime(ev({ date: '2026-12-05', start: '14:00', end: '17:30' })), true); // Sat afternoon
  assert.equal(isOvertime(ev({ date: '2026-12-05', start: '10:00', end: '13:30' })), false); // Sat morning
  assert.equal(isOvertime(ev({ date: '2026-12-20', start: '09:00', end: '12:00' })), true); // Sunday
  assert.equal(isOvertime(ev({ date: '2026-12-08', start: '22:00', end: '23:30' })), true); // night
  assert.equal(isOvertime(ev({ date: '2026-12-16', start: '09:00', end: '17:30' })), false);
});

test('slot finder avoids busy people and returns a full crew', () => {
  const events = [ev({ date: '2026-12-16', start: '08:00', end: '17:30', assignees: ['a'] })];
  const opts = suggestSlots({ state: { staff, events }, from: '2026-12-16', days: 1, durationHours: 3, crewSize: 2 });
  assert.ok(opts.length > 0);
  for (const o of opts) {
    assert.equal(o.assignees.length, 2);
    assert.ok(!o.assignees.includes('a'));
  }
});

test('slot finder skips Sundays and prefers the department asked for', () => {
  const opts = suggestSlots({ state: { staff, events: [] }, from: '2026-12-20', days: 1, durationHours: 2 });
  assert.equal(opts.length, 0);
  const eng = suggestSlots({ state: { staff, events: [] }, from: '2026-12-21', days: 1, durationHours: 2, department: 'Engineering' });
  assert.equal(eng[0].assignees[0], 'c');
});

test('helpers', () => {
  assert.equal(weekStart('2026-12-20'), '2026-12-14');
  assert.equal(weekStart('2026-12-14'), '2026-12-14');
  assert.equal(inferClient('RWS - Lorry'), 'RWS');
  assert.equal(inferClient('Collect Acrylic'), '');
  assert.equal(inferType('Off-in-Lieu for Sunday'), 'leave');
  assert.equal(inferType('NLB - Troubleshoot'), 'troubleshoot');
  assert.ok(suggestItems('take out sensor').includes('Multimeter'));
});

test('alerts include unscheduled urgent calls first', () => {
  const alerts = buildAlerts({ staff, events: [], requests: [{ id: 'r', status: 'new', priority: 'urgent', client: 'Sony', product: 'gantry' }] }, '2026-12-15');
  assert.equal(alerts[0].level, 'danger');
});
