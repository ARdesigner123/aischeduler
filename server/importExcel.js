// Imports the MQuest "Daily schedule" Excel template:
//  - one sheet per person, named "Daily schedule - <Name>"
//  - C2 = start date, row 3 = date formulas (=$C$2+N), column B = 30-minute time slots from row 5
//  - a free-text notes sheet (e.g. "Sheet2") becomes to-do notes
import ExcelJS from 'exceljs';
import { addDays, fmtDate, inferClient, inferType, suggestItems, fromMin, toMin } from '../public/js/engine.js';

const cellValue = (v) => (v && typeof v === 'object' && 'result' in v ? v.result : v);
const cellFormula = (v) => (v && typeof v === 'object' && 'formula' in v ? v.formula : typeof v === 'string' && v.startsWith('=') ? v.slice(1) : null);
const cellText = (v) => {
  const x = cellValue(v);
  if (x == null) return '';
  if (typeof x === 'object' && x.richText) return x.richText.map((r) => r.text).join('');
  return String(x).trim();
};

function timeOf(v) {
  const x = cellValue(v);
  if (x instanceof Date) {
    // Excel times come through as dates on 1899-12-30; 1900-01-01 00:00 is midnight at the end of the day.
    const m = x.getUTCHours() * 60 + x.getUTCMinutes();
    return m === 0 && x.getUTCFullYear() >= 1900 ? 24 * 60 : m;
  }
  if (typeof x === 'number') return Math.round((x % 1) * 24 * 60) || (x >= 1 ? 24 * 60 : 0);
  if (typeof x === 'string' && /^\d{1,2}:\d{2}/.test(x)) return toMin(x);
  return null;
}

const normTitle = (t) => t.replace(/\s+/g, ' ').replace(/\*$/, '').trim();

export async function importWorkbook(buffer, existingStaff = [], today = new Date().toISOString().slice(0, 10)) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);

  const staff = existingStaff.map((s) => ({ ...s }));
  const findOrAddStaff = (name) => {
    let s = staff.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!s) {
      s = { id: `sta_${name.toLowerCase().replace(/[^a-z0-9]+/g, '')}`, name, department: 'Maintenance', skills: [], phone: '', active: true, _new: true };
      staff.push(s);
    }
    return s;
  };

  const blocks = []; // raw per-person blocks before merging
  const notes = [];

  wb.eachSheet((ws) => {
    const m = ws.name.match(/schedule\s*-\s*(.+)$/i);
    const startRaw = cellValue(ws.getCell('C2').value);
    if (m && startRaw instanceof Date) {
      const person = findOrAddStaff(m[1].trim());
      const start = fmtDate(new Date(Date.UTC(startRaw.getUTCFullYear(), startRaw.getUTCMonth(), startRaw.getUTCDate())));

      // time slots in column B
      const slots = [];
      for (let r = 5; r <= 60; r++) {
        const t = timeOf(ws.getCell(r, 2).value);
        if (t == null) break;
        slots.push({ row: r, t });
      }

      for (let c = 3; c <= ws.columnCount; c++) {
        const f = cellFormula(ws.getCell(3, c).value);
        if (!f) continue;
        const off = /\+\s*(\d+)\s*$/.exec(f);
        const date = addDays(start, off ? Number(off[1]) : 0);
        let cur = null;
        const flush = () => {
          if (cur) blocks.push(cur);
          cur = null;
        };
        slots.forEach((slot, i) => {
          const text = normTitle(cellText(ws.getCell(slot.row, c).value));
          // The template marks the start and the finishing time slot of a job ("10:00 ... 17:30"),
          // so a block runs until its last marked slot; a single slot counts as 30 minutes.
          if (!text) return flush();
          if (cur && cur.title.toLowerCase() === text.toLowerCase() && cur.lastSlot === i - 1) {
            cur.lastSlot = i;
            cur.endMin = slot.t;
          } else {
            flush();
            cur = { staffId: person.id, date, title: text, startMin: slot.t, endMin: slot.t + 30, lastSlot: i };
          }
        });
        flush();
      }

      // free text under the grid (NOTES / TO DO areas)
      for (let r = (slots.at(-1)?.row || 37) + 1; r <= ws.rowCount; r++) {
        ws.getRow(r).eachCell((cell) => {
          const t = cellText(cell.value);
          if (t && !/^(notes|to do|holiday)$/i.test(t)) notes.push({ text: `${person.name}: ${t}`, done: false });
        });
      }
    } else if (!/schedule/i.test(ws.name)) {
      // A notes sheet: every text cell that is not a label becomes a note.
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          const t = cellText(cell.value);
          if (t && !/^note:?$/i.test(t) && !/^set the starting date/i.test(t) && !/daily schedule|week of/i.test(t)) notes.push({ text: t.replace(/^\*\s*/, ''), done: false });
        });
      });
    }
  });

  // Merge identical blocks worked by several people into one event with several assignees.
  const merged = new Map();
  for (const b of blocks) {
    const key = `${b.date}|${b.title.toLowerCase()}|${b.startMin}|${b.endMin}`;
    if (!merged.has(key)) merged.set(key, { ...b, assignees: [] });
    const e = merged.get(key);
    if (!e.assignees.includes(b.staffId)) e.assignees.push(b.staffId);
  }

  const events = [...merged.values()].map((b) => {
    const type = inferType(b.title);
    const allDay = type === 'leave';
    const overtime = /(^|[\s-])OT\b/.test(b.title);
    const title = b.title;
    return {
      id: `evt_${b.date.replace(/-/g, '')}_${b.startMin}_${Buffer.from(title + b.assignees.join()).toString('base64url').slice(0, 10)}`,
      title,
      client: inferClient(title),
      site: '',
      type,
      department: 'Maintenance',
      date: b.date,
      start: allDay ? '08:00' : fromMin(b.startMin),
      end: allDay ? '17:30' : fromMin(Math.min(b.endMin, 24 * 60 - 1)),
      allDay,
      assignees: b.assignees,
      manpowerRequired: b.assignees.length,
      bring: ['job', 'installation', 'troubleshoot', 'maintenance', 'delivery'].includes(type) ? suggestItems(title).map((item) => ({ item, packed: false })) : [],
      notes: '',
      status: b.date < today ? 'done' : 'scheduled', // the Excel has no status column; past entries count as done
      overtime,
      source: 'excel',
    };
  });

  events.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  return {
    staff: staff.map(({ _new, ...s }) => s),
    newStaff: staff.filter((s) => s._new).map((s) => s.name),
    events,
    notes,
  };
}
