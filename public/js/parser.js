// Reads a free-text job description ("Daniel John Bibi RWS 930am, carry gantries to casino basement 1,
// need 20 people") into a job draft. Pure functions: runs in the browser (live preview)
// and on the server (when Claude is not configured).
import { addDays, dayOfWeek, fromMin, toMin, prettyDate, suggestItems, inferType, DAY_NAMES } from './engine.js';

// Built-in client directory, copied into the Clients page the first time the app runs.
// Only addresses we are sure of are filled in; add the rest on the Clients page.
export const DEFAULT_CLIENTS = [
  { name: 'Resorts World Sentosa', short: 'RWS', aliases: ['RWS', 'Resort World Sentosa', 'Resorts World Sentosa', 'Resort World', 'Resorts World', 'RWS Casino', 'Sentosa'], address: '8 Sentosa Gateway, Sentosa Island, Singapore 098269' },
  { name: 'LASALLE College of the Arts', short: 'LASALLE', aliases: ['Lasalle', 'Lasalle College', 'LASALLE College of the Arts'], address: '1 McNally Street, Singapore 187940' },
  { name: 'National Library Board', short: 'NLB', aliases: ['NLB', 'National Library', 'National Library Board'], address: '' },
  { name: 'Sony', short: 'Sony', aliases: ['Sony', 'Sony HQ', 'Sony outlet'], address: '' },
  { name: 'TikTok', short: 'TikTok', aliases: ['TikTok', 'Tik Tok'], address: '' },
  { name: 'UAS', short: 'UAS', aliases: ['UAS'], address: '' },
  { name: 'Clementi Library', short: 'Clementi Lib', aliases: ['Clementi Library', 'Clement Library'], address: '' },
  { name: 'Bukit Panjang Library', short: 'BP Lib', aliases: ['Bukit Panjang', 'Bukit Panjang Library'], address: '' },
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const titleCase = (s) => s.replace(/\b([a-z])/g, (m) => m.toUpperCase());

// Common typos and shorthand seen in WhatsApp-style messages.
const FIXES = { caryy: 'carry', cary: 'carry', carryy: 'carry', tmr: 'tomorrow', tmrw: 'tomorrow', tml: 'tomorrow', tdy: 'today', ppl: 'people', pple: 'people', instal: 'install', mainteance: 'maintenance', maintence: 'maintenance', maintenace: 'maintenance', dismantel: 'dismantle', gantrys: 'gantries', nxt: 'next', wed: 'wednesday', thurs: 'thursday', thur: 'thursday', tues: 'tuesday' };
const fixTypos = (t) => t.replace(/[A-Za-z]+/g, (w) => {
  const f = FIXES[w.toLowerCase()];
  if (!f) return w;
  return w[0] === w[0].toUpperCase() ? f[0].toUpperCase() + f.slice(1) : f;
});

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = DAY_NAMES.map((d) => d.toLowerCase());
const DAY_SHORT = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const NOT_NAMES = new Set(['the', 'and', 'with', 'for', 'to', 'at', 'on', 'in', 'carry', 'install', 'fix', 'repair', 'collect', 'deliver', 'dismantle', 'unpack', 'pack', 'move', 'send', 'bring', 'take', 'go', 'meet', 'meeting', 'check', 'service', 'maintenance', 'troubleshoot', 'replace', 'remove', 'setup', 'set', 'prepare', 'purchase', 'buy', 'urgent', 'please', 'today', 'tomorrow', 'next', 'this', 'job', 'site', 'need', 'people', 'casino', 'basement', 'level', 'hotel', 'lorry', 'office', 'store', 'heavy', 'all', 'team', 'crew', 'staff', 'standby', 'ot', 'am', 'pm', ...DAYS, ...MONTHS]);
const PLACE_WORDS = 'casino|basement|level|lvl|floor|carpark|car park|lobby|ballroom|hotel|tower|block|blk|unit|loading bay|loading dock|hall|room|wing|entrance|exit|outlet|store|warehouse|atrium|gallery|theatre|kitchen|back of house|boh|b\\d';

export function matchClient(text, clients = []) {
  let best = null;
  for (const c of clients) {
    for (const alias of [c.name, c.short, ...(c.aliases || [])].filter(Boolean)) {
      const m = new RegExp(`(^|[^A-Za-z0-9])(${esc(alias).replace(/\s+/g, '\\s+')})(?![A-Za-z0-9])`, 'i').exec(text);
      if (m && (!best || m[2].length > best.match.length)) best = { client: c, match: m[2], index: m.index + m[1].length };
    }
  }
  return best;
}

// Finds times like 930am, 9:30am, 9.30 pm, 1400hrs, 14:00, noon, "at 9".
function findTimes(t) {
  const out = [];
  const add = (index, length, min) => {
    if (min == null || min < 0 || min > 24 * 60) return;
    if (out.some((o) => index < o.index + o.length && o.index < index + length)) return;
    out.push({ index, length, min });
  };
  const ampm = (h, m, ap) => {
    let hh = Number(h);
    if (hh > 12 || hh === 0) return null;
    if (ap === 'pm' && hh < 12) hh += 12;
    if (ap === 'am' && hh === 12) hh = 0;
    return hh * 60 + Number(m || 0);
  };
  let m;
  const r1 = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/gi; // 9am, 9:30am, 9.30 pm
  while ((m = r1.exec(t))) add(m.index, m[0].length, ampm(m[1], m[2], m[3][0].toLowerCase() + 'm'));
  const r2 = /\b(\d{1,2})(\d{2})\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/gi; // 930am, 1230pm
  while ((m = r2.exec(t))) add(m.index, m[0].length, ampm(m[1], m[2], m[3][0].toLowerCase() + 'm'));
  const r3 = /\b([01]?\d|2[0-3])[:.]?([0-5]\d)\s*(?:hrs?|h)\b/gi; // 1400hrs, 14:00h
  while ((m = r3.exec(t))) add(m.index, m[0].length, Number(m[1]) * 60 + Number(m[2]));
  const r4 = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g; // 14:00
  while ((m = r4.exec(t))) add(m.index, m[0].length, Number(m[1]) * 60 + Number(m[2]));
  const r5 = /\b(noon|midday)\b/gi;
  while ((m = r5.exec(t))) add(m.index, m[0].length, 12 * 60);
  const r6 = /\b(?:at|from)\s+(\d{1,2})(?![\d:.]|\s*(?:am|pm|people|pax|men|hrs?|h\b))/gi; // "at 9" -> 9am, "at 3" -> 3pm
  while ((m = r6.exec(t))) {
    const h = Number(m[1]);
    if (h >= 1 && h <= 12) add(m.index, m[0].length, (h < 7 ? h + 12 : h) * 60);
  }
  return out.sort((a, b) => a.index - b.index);
}

function findDate(t, today) {
  const lower = t.toLowerCase();
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(t);
  if (m) return { date: m[0], index: m.index, length: m[0].length };
  m = /\b(\d{1,2})(?:st|nd|rd|th)?[\s-]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:[\s-]*(\d{4}))?/i.exec(t);
  if (m) {
    const y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    let date = `${y}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    if (!m[3] && date < addDays(today, -30)) date = `${y + 1}${date.slice(4)}`;
    return { date, index: m.index, length: m[0].length };
  }
  m = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(t); // Singapore style day/month
  if (m && Number(m[2]) <= 12 && Number(m[1]) <= 31) {
    let y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    if (y < 100) y += 2000;
    let date = `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    if (!m[3] && date < addDays(today, -30)) date = `${y + 1}${date.slice(4)}`;
    return { date, index: m.index, length: m[0].length };
  }
  m = /\b(day after tomorrow|tomorrow|today|tonight)\b/i.exec(t);
  if (m) {
    const k = m[1].toLowerCase();
    return { date: addDays(today, k === 'day after tomorrow' ? 2 : k === 'tomorrow' ? 1 : 0), index: m.index, length: m[0].length };
  }
  m = /\b(next\s+|this\s+|coming\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|thu|fri|sat)\b/i.exec(lower);
  if (m) {
    const word = m[2];
    const idx = word.length > 3 ? DAYS.indexOf(word) : DAY_SHORT[word];
    let diff = (idx - dayOfWeek(today) + 7) % 7;
    if (m[1]?.trim() === 'next' && diff === 0) diff = 7;
    return { date: addDays(today, diff), index: m.index, length: m[0].length };
  }
  return null;
}

/**
 * @param {string} raw     what the user typed
 * @param {object} ctx     { staff, clients, today: 'YYYY-MM-DD', nowMin: minutes since midnight }
 * @returns {{ event, hints: string[], unknownPeople: string[], client: object|null }}
 */
export function parseJobText(raw, { staff = [], clients = [], today, nowMin = 0 } = {}) {
  const original = raw.trim();
  const t = fixTypos(original);
  const lower = t.toLowerCase();
  const hints = [];
  const cut = []; // [index, length] spans that are not part of the title

  // --- client & site
  const cm = matchClient(t, clients);
  const client = cm?.client || null;
  if (cm) cut.push([cm.index, cm.match.length]);
  const place = new RegExp(`\\b(?:(?:at|to|in|inside|near|the)\\s+)*((?:${PLACE_WORDS})\\b(?:\\s*[#-]?\\s*[a-z]?\\d+[a-z]?(?:-\\d+)?)?(?:\\s+(?:${PLACE_WORDS})\\b(?:\\s*[a-z]?\\d+)?)*)`, 'i').exec(t);
  let siteDetail = '';
  if (place) {
    siteDetail = titleCase(place[1].replace(/^(the|a)\s+/i, '').trim().toLowerCase()).replace(/\bB(\d)\b/g, 'B$1');
    cut.push([place.index, place[0].length]);
  }
  const site = [siteDetail, client?.address].filter(Boolean).join(' · ');

  // --- people we know, and names we don't
  const assignees = [];
  for (const s of staff) {
    const m = new RegExp(`\\b${esc(s.name).replace(/\s+/g, '\\s+')}\\b`, 'i').exec(t);
    if (m) {
      assignees.push(s.id);
      cut.push([m.index, m[0].length]);
    }
  }
  const unknownPeople = [];
  // Capitalised words at the very start, or after "with", that are not clients, verbs or places.
  const nameRuns = [/^((?:[A-Z][a-z]+[\s,&]+(?:and\s+)?)+)/, /\bwith\s+((?:[A-Z][a-z]+[\s,&]*(?:and\s+)?)+)/];
  for (const re of nameRuns) {
    const m = re.exec(t);
    if (!m) continue;
    let offset = m.index + m[0].indexOf(m[1]);
    for (const w of m[1].split(/([\s,&]+|\band\b)/)) {
      const word = w.trim();
      if (/^[A-Z][a-z]+$/.test(word)) {
        const inClient = cm && offset >= cm.index && offset < cm.index + cm.match.length;
        const known = staff.some((s) => s.name.toLowerCase().split(/\s+/).includes(word.toLowerCase()));
        if (inClient || NOT_NAMES.has(word.toLowerCase())) break;
        if (!known && !unknownPeople.includes(word)) {
          unknownPeople.push(word);
          cut.push([offset, word.length]);
        }
      }
      offset += w.length;
    }
  }

  // --- date & time
  const d = findDate(t, today);
  if (d) cut.push([d.index, d.length]);
  let start = null;
  let end = null;
  // "9-12pm", "2 to 5pm": the first number borrows am/pm from the second
  const range = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:-|–|to|till|until)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i.exec(t);
  if (range) {
    let a = Number(range[1]) % 12;
    let b = Number(range[4]) % 12;
    const apB = range[6].toLowerCase();
    const apA = range[3]?.toLowerCase();
    if (apB === 'pm') b += 12;
    if (apA === 'pm' || (!apA && apB === 'pm' && a + 12 <= b)) a += 12;
    start = a * 60 + Number(range[2] || 0);
    end = b * 60 + Number(range[5] || 0);
    cut.push([range.index, range[0].length]);
  }
  const times = findTimes(t).filter((x) => !range || x.index + x.length <= range.index || x.index >= range.index + range[0].length);
  times.forEach((x) => cut.push([x.index, x.length]));
  if (start == null && times.length) {
    start = times[0].min;
    const next = times[1];
    if (next && /^\s*(?:-|–|to|till|until|til)\s*$/i.test(t.slice(times[0].index + times[0].length, next.index))) end = next.min;
  }
  const dur = /(?:\bfor\s+)?(?<![\d:.])(\d{1,2}(?:\.\d+)?)\s*(?:hours?|hrs?)\b|\b(half[\s-]day|full[\s-]day|whole[\s-]day|all[\s-]day)\b/i.exec(t);
  let allDay = false;
  if (dur) {
    cut.push([dur.index, dur[0].length]);
    if (dur[1]) {
      if (start == null) start = toMin('09:00');
      end ??= start + Math.round(Number(dur[1]) * 60);
    } else if (/half/i.test(dur[2])) {
      start ??= toMin('08:30');
      end ??= start + 4 * 60;
    } else {
      start ??= toMin('08:30');
      end ??= toMin('17:30');
    }
  }
  if (start == null) {
    start = toMin('08:30');
    end = toMin('17:30');
    hints.push('No time given: set to a full working day (08:30–17:30).');
  } else if (end == null) {
    const guess = /meeting|standby/i.test(t) ? 1 : 3;
    end = Math.min(start + guess * 60, 23 * 60 + 30);
    hints.push(`No end time given: estimated ${guess} hour${guess > 1 ? 's' : ''} (until ${fromMin(end)}).`);
  }
  if (end <= start) end = Math.min(start + 60, 23 * 60 + 59);

  let date = d?.date;
  if (!date) {
    date = start > nowMin + 30 ? today : addDays(today, 1);
    if (dayOfWeek(date) === 0) date = addDays(date, 1);
    hints.push(`No date given: set to ${date === today ? 'today' : 'the next working day'} (${prettyDate(date)}).`);
  }

  // --- manpower
  let manpower = 0;
  let extra = 0;
  const mp = /\b(?:at\s+least|min(?:imum)?(?:\s+of)?|need(?:s|ed)?|require[sd]?|people\s+needed|manpower(?:\s+needed)?|pax\s+needed|total(?:\s+of)?)\s*:?\s*(\d{1,3})\s*(more|additional|extra)?\b/i.exec(t)
    || /\b(\d{1,3})\s*(more|additional|extra)?\s*(?:people|pax|men|manpower|workers|persons|staff|crew|guys)\b/i.exec(t);
  if (mp) {
    if (mp[2]) extra = Number(mp[1]);
    else manpower = Number(mp[1]);
    const full = new RegExp(`${esc(mp[0])}(?:\\s*(?:people|pax|men|manpower|workers|persons|staff|crew|guys|needed))*`, 'i').exec(t);
    cut.push([full.index, full[0].length]);
    const before = /\b(?:people|manpower|pax)\s+needed\b|\bneed\s+(?:at\s+least\s+)?$/i.exec(t.slice(0, full.index));
    if (before) cut.push([before.index, before[0].length]);
  }
  const named = assignees.length + unknownPeople.length;
  const manpowerRequired = Math.max(manpower, named + extra, assignees.length, 1);

  // --- bring list
  const bringMatch = /\b(?:bring|take along|carry along|pack)\s+(.+?)(?:[.;]|$)/i.exec(t);
  let bring;
  if (bringMatch) {
    bring = bringMatch[1].split(/,|\band\b|\+/).map((s) => s.trim()).filter(Boolean).map((s) => s[0].toUpperCase() + s.slice(1));
    cut.push([bringMatch.index, bringMatch[0].length]);
  } else bring = suggestItems(t);

  // --- short title from what is left
  // also drop the little word in front of a removed part ("on Friday", "to NLB", "at 9am")
  for (const c of [...cut]) {
    const m = /\b(on|at|by|from|this|next|for|to|in|the)\s+$/i.exec(t.slice(0, c[0]));
    if (m) cut.push([m.index, m[0].length]);
  }
  const mask = [...t];
  for (const [i, len] of cut) for (let k = i; k < i + len && k < mask.length; k++) mask[k] = ' ';
  const rest = mask.join('');
  const clauses = rest.split(/[.;\n]|,(?!\d)/).map((c) => c.replace(/\s+/g, ' ').trim()).filter((c) => /[a-z]{3,}/i.test(c));
  const stop = /^(?:and|the|to|at|on|in|for|with|by|from|of|please|pls|go|going|will|need|needs|is|are|be|also|then|like|ok|okay)$/i;
  let action = (clauses.find((c) => /\b(carry|install|fix|repair|collect|deliver|dismantle|unpack|move|service|check|replace|remove|set ?up|prepare|troubleshoot|clean|paint|survey|measure|mark|standby|meeting|purchase|buy|maintenance|inspect)/i.test(c)) || clauses[0] || '').trim();
  let words = action.split(' ').filter((w) => /[a-z0-9]/i.test(w));
  while (words.length && stop.test(words[0])) words.shift();
  while (words.length && stop.test(words[words.length - 1])) words.pop();
  action = words.join(' ').replace(/\s+like\s+(.+)$/i, ' ($1)').replace(/\s+such as\s+(.+)$/i, ' ($1)');
  words = action.split(' ');
  if (words.length > 7) action = `${words.slice(0, 7).join(' ')}…`;
  action = action ? action[0].toUpperCase() + action.slice(1) : '';
  const prefix = client ? client.short || client.name : '';
  const title = [prefix, action].filter(Boolean).join(' – ') || 'New job';

  if (unknownPeople.length) hints.push(`Not in the Team list yet: ${unknownPeople.join(', ')}. Add them so they can be scheduled.`);
  if (!client) hints.push('Client not recognised. Pick one from the Clients list or add a new client.');
  else if (!client.address) hints.push(`No address saved for ${client.name} yet. Add it on the Clients page and it will fill in automatically.`);

  const event = {
    title,
    client: client?.name || '',
    site,
    type: inferType(`${action} ${t}`),
    department: 'Maintenance',
    date,
    start: fromMin(start),
    end: fromMin(Math.min(end, 23 * 60 + 59)),
    allDay,
    assignees,
    manpowerRequired,
    bring,
    notes: original,
  };
  return { event, hints, unknownPeople, client };
}
