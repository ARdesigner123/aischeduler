import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJobText, DEFAULT_CLIENTS } from '../public/js/parser.js';

const ctx = { staff: [{ id: 'a', name: 'Ah Wea' }, { id: 'b', name: 'Yong Tack' }], clients: DEFAULT_CLIENTS, today: '2026-12-16', nowMin: 10 * 60 };
const parse = (s, extra = {}) => parseJobText(s, { ...ctx, ...extra });

test('the RWS message from the Staff Desk', () => {
  const text = 'Daniel John Bibi Resort World Sentosa 930am . Caryy heavy products like gantries the casino basement 1. people needed at least 20';
  const { event: e, unknownPeople } = parse(text);
  assert.equal(e.title, 'RWS – Carry heavy products (gantries)');
  assert.equal(e.client, 'Resorts World Sentosa');
  assert.match(e.site, /^Casino Basement 1 · 8 Sentosa Gateway/);
  assert.equal(e.start, '09:30');
  assert.equal(e.end, '12:30'); // no end given: 3h estimate, not 23:30
  assert.equal(e.manpowerRequired, 20);
  assert.deepEqual(unknownPeople, ['Daniel', 'John', 'Bibi']);
  assert.equal(e.notes, text); // full message kept in notes
  assert.ok(e.bring.some((b) => /trolley/i.test(b)));
});

test('no date: today if the time is still ahead, else next working day', () => {
  assert.equal(parse('RWS 3pm check gantry').event.date, '2026-12-16');
  assert.equal(parse('RWS 9am check gantry').event.date, '2026-12-17');
  assert.equal(parse('RWS 9am check gantry', { today: '2026-12-19', nowMin: 12 * 60 }).event.date, '2026-12-21'); // skip Sunday
});

test('times, ranges and durations', () => {
  const r = (s) => { const e = parse(s).event; return `${e.start}-${e.end}`; };
  assert.equal(r('NLB friday 10am-3pm'), '10:00-15:00');
  assert.equal(r('Lasalle tmr 2-5pm'), '14:00-17:00');
  assert.equal(r('RWS lorry 1400hrs for 2 hours'), '14:00-16:00');
  assert.equal(r('Sony 9:30 am to 11.45am'), '09:30-11:45');
  assert.equal(r('Sony 1230pm'), '12:30-15:30');
  assert.equal(r('UAS full day'), '08:30-17:30');
});

test('known staff are assigned, "more people" adds to the crew', () => {
  const { event: e } = parse('Ah Wea and Yong Tack to NLB on Friday 10am-3pm to take out sensor, need 2 more people, bring ladder and multimeter');
  assert.deepEqual(e.assignees, ['a', 'b']);
  assert.equal(e.manpowerRequired, 4);
  assert.equal(e.date, '2026-12-18');
  assert.equal(e.title, 'NLB – Take out sensor');
  assert.deepEqual(e.bring, ['Ladder', 'Multimeter']);
});

test('dates in Singapore formats', () => {
  assert.equal(parse('RWS 18/12 9am').event.date, '2026-12-18');
  assert.equal(parse('RWS 5 Jan 9am').event.date, '2027-01-05');
  assert.equal(parse('RWS next monday 9am').event.date, '2026-12-21');
});

test('start and end times in many ways of writing them', () => {
  const cases = {
    'RWS 10am carry gantries, ends at 9 30pm': '10:00-21:30',
    'RWS carry gantries ends at 9 30pm': '08:30-21:30',
    'NLB install sensor 930am till 9 30pm': '09:30-21:30',
    'start 9am end 6pm NLB': '09:00-18:00',
    'NLB from 9 to 5': '09:00-17:00',
    'NLB 9-12pm': '09:00-12:00',
    'NLB 2 to 5pm': '14:00-17:00',
    'Sony 1400hrs to 1800hrs': '14:00-18:00',
    'TikTok 9.30am-1pm': '09:30-13:00',
    'TikTok meet at 8am finish by 5': '08:00-17:00',
    'TikTok at 9 until 6': '09:00-18:00',
    'RWS start at 0830 end at 2130': '08:30-21:30',
    'RWS half past 9 till noon': '09:30-12:00',
    'RWS 9 30 at night standby': '21:30-22:30',
    'RWS finish by 9 30pm, 4 hours': '17:30-21:30',
    'RWS 10am, done by 930pm': '10:00-21:30',
    'Sony 10am fix 2 to 3 screens': '10:00-13:00',
  };
  for (const [text, want] of Object.entries(cases)) {
    const { event: e } = parse(text);
    assert.equal(`${e.start}-${e.end}`, want, text);
  }
});

test('an end time the user typed is never replaced by a guess', () => {
  const { event: e, hints, timesGiven } = parse('RWS carry gantries ends at 9 30pm');
  assert.equal(e.end, '21:30');
  assert.ok(!hints.some((h) => /No end time/.test(h)));
  assert.ok(hints.some((h) => /No start time/.test(h)));
  assert.deepEqual(timesGiven, { start: false, end: true });
  assert.equal(e.date, '2026-12-16'); // ends tonight, so still today
});

test('ranges of people, hours and days', () => {
  assert.equal(parse('need 2 to 3 people at NLB').event.manpowerRequired, 3);
  assert.equal(parse('RWS 2-3 hours fix gantry 9am').event.end, '12:00');
  const r = parse('NLB 5-6 Jan install');
  assert.equal(r.event.date, '2027-01-05');
  assert.ok(r.hints.some((h) => /2 days/.test(h)));
  assert.ok(!/\d-/.test(r.event.title));
});
