// Runs the Neon storage code against a real Postgres, with the Neon HTTP driver
// swapped for `pg`. Skipped unless TEST_PG_URL is set, e.g.
//   TEST_PG_URL=postgres://user:pass@localhost/db npm test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const url = process.env.TEST_PG_URL;

test('neon store against Postgres', { skip: !url && 'set TEST_PG_URL to run' }, async () => {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url });
  await pool.query('DROP TABLE IF EXISTS records');

  // Minimal stand-in for `neon()`: tagged template -> lazy query, plus .transaction().
  const makeSql = () => {
    const lazy = (text, params) => {
      const q = { text, params };
      q.then = (ok, bad) => pool.query(text, params).then((r) => r.rows).then(ok, bad);
      q.catch = (bad) => q.then(undefined, bad);
      return q;
    };
    const sql = (strings, ...vals) => lazy(strings.reduce((t, s, i) => t + s + (i < vals.length ? `$${i + 1}` : ''), ''), vals);
    sql.transaction = async (qs) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = [];
        for (const q of qs) out.push((await c.query(q.text, q.params)).rows);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    };
    return sql;
  };
  mock.module('@neondatabase/serverless', { namedExports: { neon: makeSql } });
  process.env.DATABASE_URL = 'postgres://mock';
  const store = await import(`../server/store.js?neon=${Date.now()}`);
  assert.equal(store.driver, 'neon');

  const a = await store.insert('staff', { name: 'Ah Wea', department: 'Maintenance' });
  const b = await store.insert('staff', { name: 'Yong Tack', department: 'Maintenance' });
  assert.match(a.id, /^sta_/);
  const ev = await store.insert('events', { title: 'RWS', date: '2026-12-16', start: '09:00', end: '17:30', assignees: [a.id, b.id], bring: [{ item: 'Ladder', packed: false }] });

  const upd = await store.update('events', ev.id, { status: 'done', id: 'hacked' });
  assert.equal(upd.status, 'done');
  assert.equal(upd.id, ev.id);
  assert.deepEqual(upd.bring, [{ item: 'Ladder', packed: false }]);
  assert.equal(await store.update('events', 'nope', { status: 'done' }), null);

  assert.equal(await store.remove('staff', a.id), true);
  assert.deepEqual((await store.get('events', ev.id)).assignees, [b.id]);

  let s = await store.getState();
  assert.equal(s.staff.length, 1);
  assert.equal(s.events.length, 1);

  await store.replaceAll({ staff: [{ id: 'x', name: 'X' }], events: [], notes: [{ text: 'n1' }, { text: 'n2' }] });
  s = await store.getState();
  assert.deepEqual(s.staff.map((x) => x.id), ['x']);
  assert.equal(s.events.length, 0);
  assert.equal(s.notes.length, 2);
  assert.ok(s.notes.every((n) => n.id && n.createdAt));

  // a failing transaction must leave the old data in place
  await assert.rejects(store.replaceAll({ staff: [{ id: 'dup' }, { id: 'dup' }] }));
  assert.deepEqual((await store.list('staff')).map((x) => x.id), ['x']);

  await pool.end();
});
