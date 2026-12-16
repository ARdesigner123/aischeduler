// Storage. Uses Neon Postgres when DATABASE_URL is set (required on Vercel),
// otherwise a local JSON file (handy for trying the app on one PC).
//
// Neon layout: one table, one row per record, the record itself as JSONB.
//   records(collection, id, data, created_at, updated_at)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { neon } from '@neondatabase/serverless';

export const COLLECTIONS = ['staff', 'events', 'requests', 'delays', 'notes', 'clients', 'settings'];
export const newId = (prefix) => `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
const empty = () => Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
const stamp = (item, prefix = 'rec') => ({ ...item, id: item.id || newId(prefix), createdAt: item.createdAt || new Date().toISOString() });

const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL;
export const driver = DATABASE_URL ? 'neon' : 'file';

// ---------------------------------------------------------------- Neon
function neonStore() {
  const sql = neon(DATABASE_URL);
  let ready = null;
  const init = () =>
    (ready ??= sql`
      CREATE TABLE IF NOT EXISTS records (
        collection text NOT NULL,
        id text NOT NULL,
        data jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (collection, id)
      )`.catch((e) => {
      ready = null;
      throw e;
    }));

  const bulkInsert = (rows) =>
    sql`INSERT INTO records (collection, id, data)
        SELECT x->>'c', x->>'id', x->'d' FROM jsonb_array_elements(${JSON.stringify(rows)}::jsonb) AS x`;

  return {
    init,
    async getState() {
      await init();
      const rows = await sql`SELECT collection, data FROM records ORDER BY created_at, id`;
      const state = empty();
      for (const r of rows) state[r.collection]?.push(r.data);
      return state;
    },
    async list(col) {
      await init();
      return (await sql`SELECT data FROM records WHERE collection = ${col} ORDER BY created_at, id`).map((r) => r.data);
    },
    async get(col, id) {
      await init();
      return (await sql`SELECT data FROM records WHERE collection = ${col} AND id = ${id}`)[0]?.data ?? null;
    },
    async insert(col, item) {
      await init();
      const rec = stamp(item, col.slice(0, 3));
      await sql`INSERT INTO records (collection, id, data) VALUES (${col}, ${rec.id}, ${JSON.stringify(rec)}::jsonb)
                ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`;
      return rec;
    },
    async update(col, id, patch) {
      await init();
      const { id: _ignore, ...rest } = patch;
      const p = { ...rest, updatedAt: new Date().toISOString() };
      const rows = await sql`UPDATE records SET data = data || ${JSON.stringify(p)}::jsonb, updated_at = now()
                             WHERE collection = ${col} AND id = ${id} RETURNING data`;
      return rows[0]?.data ?? null;
    },
    async remove(col, id) {
      await init();
      const rows = await sql`DELETE FROM records WHERE collection = ${col} AND id = ${id} RETURNING id`;
      if (col === 'staff')
        await sql`UPDATE records SET data = jsonb_set(data, '{assignees}', COALESCE(data->'assignees', '[]'::jsonb) - ${id}::text)
                  WHERE collection = 'events' AND data->'assignees' ? ${id}`;
      return rows.length > 0;
    },
    async replaceAll(next) {
      await init();
      const rows = COLLECTIONS.flatMap((c) => (next[c] || []).map((item) => {
        const d = stamp(item);
        return { c, id: d.id, d };
      }));
      await sql.transaction([sql`DELETE FROM records`, bulkInsert(rows)]);
    },
  };
}

// ---------------------------------------------------------------- JSON file
function fileStore() {
  const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
  const DB_FILE = path.join(DATA_DIR, 'db.json');
  let db;
  try {
    db = { ...empty(), ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
  } catch {
    db = empty();
  }
  const save = () => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(`${DB_FILE}.tmp`, JSON.stringify(db, null, 2));
    fs.renameSync(`${DB_FILE}.tmp`, DB_FILE);
  };
  return {
    init: async () => {},
    getState: async () => structuredClone(db),
    list: async (col) => structuredClone(db[col]),
    get: async (col, id) => structuredClone(db[col].find((x) => x.id === id) ?? null),
    async insert(col, item) {
      const rec = stamp(item, col.slice(0, 3));
      db[col] = db[col].filter((x) => x.id !== rec.id);
      db[col].push(rec);
      save();
      return rec;
    },
    async update(col, id, patch) {
      const i = db[col].findIndex((x) => x.id === id);
      if (i < 0) return null;
      db[col][i] = { ...db[col][i], ...patch, id, updatedAt: new Date().toISOString() };
      save();
      return db[col][i];
    },
    async remove(col, id) {
      const before = db[col].length;
      db[col] = db[col].filter((x) => x.id !== id);
      if (col === 'staff') for (const ev of db.events) ev.assignees = (ev.assignees || []).filter((a) => a !== id);
      save();
      return db[col].length < before;
    },
    async replaceAll(next) {
      db = { ...empty(), ...Object.fromEntries(COLLECTIONS.map((c) => [c, (next[c] || []).map(stamp)])) };
      save();
    },
  };
}

const impl = driver === 'neon' ? neonStore() : fileStore();
export const { init, getState, list, get, insert, update, remove, replaceAll } = impl;
