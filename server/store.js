// Tiny JSON-file database. Good for a single office; swap for a real DB later if needed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const COLLECTIONS = ['staff', 'events', 'requests', 'delays', 'notes'];

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const empty = () => Object.fromEntries(COLLECTIONS.map((c) => [c, []]));

let db = load();

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return { ...empty(), ...raw };
  } catch {
    return empty();
  }
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(5).toString('hex')}`;

export const getState = () => db;
export const list = (col) => db[col];
export const get = (col, id) => db[col].find((x) => x.id === id);

export function insert(col, item) {
  const rec = { ...item, id: item.id || newId(col.slice(0, 3)), createdAt: item.createdAt || new Date().toISOString() };
  db[col].push(rec);
  save();
  return rec;
}

export function update(col, id, patch) {
  const i = db[col].findIndex((x) => x.id === id);
  if (i < 0) return null;
  db[col][i] = { ...db[col][i], ...patch, id, updatedAt: new Date().toISOString() };
  save();
  return db[col][i];
}

export function remove(col, id) {
  const before = db[col].length;
  db[col] = db[col].filter((x) => x.id !== id);
  if (col === 'staff') for (const ev of db.events) ev.assignees = (ev.assignees || []).filter((a) => a !== id);
  save();
  return db[col].length < before;
}

export function replaceAll(next) {
  db = { ...empty(), ...next };
  save();
}
