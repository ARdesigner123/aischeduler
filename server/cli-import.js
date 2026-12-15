// Usage: npm run import -- path/to/Schedule.xlsx [--replace]
import fs from 'node:fs';
import * as store from './store.js';
import { importWorkbook } from './importExcel.js';

const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) {
  console.error('Usage: npm run import -- path/to/Schedule.xlsx [--replace]');
  process.exit(1);
}
const replace = process.argv.includes('--replace');
const state = store.getState();
const result = await importWorkbook(fs.readFileSync(file), state.staff);
const events = replace ? result.events : [...state.events.filter((e) => !result.events.some((n) => n.id === e.id)), ...result.events];
const known = new Set(state.notes.map((n) => n.text));
const notes = [...(replace ? [] : state.notes), ...result.notes.filter((n) => replace || !known.has(n.text)).map((n) => ({ ...n, id: store.newId('not') }))];
store.replaceAll({ ...state, staff: result.staff, events, notes });
console.log(`Imported ${result.events.length} events and ${result.notes.length} notes. New staff: ${result.newStaff.join(', ') || 'none'}.`);
