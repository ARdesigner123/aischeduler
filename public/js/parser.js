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

// --- times -------------------------------------------------------------------
// Finds every clock time in the text and remembers how sure we are about am/pm:
//   9:30pm, 9.30 pm, 9 30pm, 930pm, 21:30, 2130hrs, noon, half past 9, "at 9", "until 6"
// Each time also gets a role from the words in front of it:
//   "start/from/arrive/meet at"  -> start      "end/finish/until/till/done by" -> end
const AP = '(a\\.?m\\.?|p\\.?m\\.?)(?![a-z])';
const NOT_TIME_AFTER = '(?![\\d:.]|\\s+\\d|\\s*(?:am|pm|a\\.m|p\\.m|people|pax|men|persons?|workers?|guys|crew|staff|hrs?|hours?|h\\b|mins?|minutes?|days?|weeks?|months?|more|extra|st\\b|nd\\b|rd\\b|th\\b|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))';
const START_WORDS = /(?:\b(?:start|starts|starting|started|begin|begins|beginning|from|arrive|arrives|arriving|arrival|reach|reaching|meet|meeting|report|reporting|depart|leave|leaving|call\s*time|time\s*in)\b)[\s:,-]*(?:at|by|around|about|abt|~|@)?\s*$/i;
const END_WORDS = /(?:\b(?:end|ends|ending|ended|finish|finishes|finishing|finished|done|complete|completed|completing|until|till|til|untill|latest|knock\s*off|wrap\s*up|to|by|dismiss|release)\b|-|–)[\s:,-]*(?:at|by|around|about|abt|~|@|before)?\s*$/i;
const NIGHT_AFTER = /^\s*(?:at\s+night|tonight|in\s+the\s+(?:evening|night|afternoon)|night)\b/i;
const MORNING_AFTER = /^\s*(?:in\s+the\s+morning|morning)\b/i;

function findTimes(t) {
  const out = [];
  const add = (index, length, h, m, ap, h24 = false) => {
    h = Number(h); m = Number(m || 0);
    if (h24 ? h > 23 : (h > 12 || h < 0)) return;
    if (m > 59) return;
    if (out.some((o) => index < o.index + o.length && o.index < index + length)) return;
    out.push({ index, length, h, m, ap: ap ? ap[0].toLowerCase() + 'm' : null, h24 });
  };
  let x;
  const each = (re, fn) => { re.lastIndex = 0; while ((x = re.exec(t))) fn(x); };
  // explicit am/pm first, most specific patterns first
  each(new RegExp(`\\b(\\d{1,2})[:.](\\d{2})\\s*${AP}`, 'gi'), (x) => add(x.index, x[0].length, x[1], x[2], x[3]));       // 9:30pm, 9.30 pm
  each(new RegExp(`\\b(\\d{1,2})\\s+([0-5]\\d)\\s*${AP}`, 'gi'), (x) => add(x.index, x[0].length, x[1], x[2], x[3]));      // 9 30pm
  each(new RegExp(`\\b(\\d{1,2})([0-5]\\d)\\s*${AP}`, 'gi'), (x) => add(x.index, x[0].length, x[1], x[2], x[3]));          // 930pm
  each(new RegExp(`\\b(\\d{1,2})\\s*${AP}`, 'gi'), (x) => add(x.index, x[0].length, x[1], 0, x[2]));                       // 9pm
  each(new RegExp(`\\b(half|quarter)\\s+(past|to)\\s+(\\d{1,2})(?:\\s*${AP})?`, 'gi'), (x) => {                           // half past 9
    const past = x[2].toLowerCase() === 'past';
    const mins = x[1].toLowerCase() === 'half' ? 30 : 15;
    let h = Number(x[3]);
    if (!past) h = h === 1 ? 12 : h - 1;
    add(x.index, x[0].length, h, past ? mins : 60 - mins, x[4]);
  });
  // 24-hour clock
  each(/\b([01]?\d|2[0-3])[:.]?([0-5]\d)\s*(?:hrs?|h)\b/gi, (x) => add(x.index, x[0].length, x[1], x[2], null, true));     // 2130hrs
  each(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*(?:am|pm))/gi, (x) => add(x.index, x[0].length, x[1], x[2], null, Number(x[1]) >= 13 || x[1].length === 2 && x[1][0] === '0'));
  // bare numbers only count after a time word: "at 9", "until 6", "ends at 9 30", "from 0830"
  const lead = '\\b(?:at|from|until|till|til|by|before|around|abt|about|ends?|finish(?:es)?|starts?|@)\\s+';
  each(new RegExp(`${lead}([01]\\d|2[0-3])([0-5]\\d)\\b(?!\\s*(?:am|pm|people|pax))`, 'gi'), (x) => add(x.index + x[0].indexOf(x[1]), x[1].length + x[2].length, x[1], x[2], null, true)); // at 0830 / 2130
  each(new RegExp(`${lead}(\\d{1,2})(?:[.\\s]([0-5]\\d))?${NOT_TIME_AFTER}`, 'gi'), (x) => {
    const at = x.index + x[0].search(/\d/); // the lead words have no digits
    add(at, x.index + x[0].length - at, x[1], x[2], null);
  });
  // a plain number with "at night" / "in the morning" after it: "9 30 at night"
  each(/\b(\d{1,2})(?:[.\s:]([0-5]\d))?(?=\s*(?:at\s+night|tonight|in\s+the\s+(?:morning|evening|night|afternoon)))/gi, (x) => add(x.index, x[0].length, x[1], x[2], null));
  // plain numbers on either side of a range: "9 to 5", "9-12pm", "2 till 5pm"
  each(/(?<![\d/#.:-])(?<!\b(?:level|lvl|floor|unit|blk|block|room|no|b)\s*)\b(\d{1,2})(?:[.:]([0-5]\d))?\s*(?:-|–|to|till|until|til)\s*(\d{1,2})(?:[.:]([0-5]\d))?(?![\d/])(?!\s*(?:people|pax|men|persons?|workers?|guys|crew|staff|hrs?|hours?|h\b|mins?|minutes?|days?|weeks?|months?|more|extra|st\b|nd\b|rd\b|th\b|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/gi, (x) => {
    // "fix 2 to 3 screens" is not a time: only accept a plain range after from/between/time,
    // before am/pm or a break in the sentence, or when it looks like a work shift (9 to 5, 8-12)
    const before = t.slice(0, x.index);
    const after = t.slice(x.index + x[0].length);
    const a = Number(x[1]);
    const ok = /\b(?:from|between|time|timing|hours?|shift|@)\s*:?\s*$/i.test(before)
      || /^\s*(?:[ap]\.?m\b|[,.;!)\n]|$|(?:at|on|in|for|today|tomorrow|tonight|then|and|with|this|next)\b)/i.test(after)
      || (a >= 7 && a <= 12 && /^\s*(?:[A-Z]|(?:carry|install|fix|repair|deliver|collect|service|check|setup|set up|dismantle|move|standby))/.test(after) && Number(x[3]) !== a);
    if (!ok) return;
    add(x.index, x[1].length + (x[2] ? x[2].length + 1 : 0), x[1], x[2], null);
    const at = x.index + x[0].length - x[3].length - (x[4] ? x[4].length + 1 : 0);
    add(at, x.index + x[0].length - at, x[3], x[4], null);
  });
  each(/\b(noon|midday)\b/gi, (x) => add(x.index, x[0].length, 12, 0, 'pm'));
  each(/\bmidnight\b/gi, (x) => add(x.index, x[0].length, 11, 59, 'pm'));

  for (const o of out) {
    const before = t.slice(Math.max(0, o.index - 30), o.index);
    const after = t.slice(o.index + o.length, o.index + o.length + 25);
    const s = START_WORDS.exec(before);
    const e = END_WORDS.exec(before);
    o.role = s ? 'start' : e ? 'end' : null;
    const lead = s || e;
    o.cutFrom = lead ? o.index - (before.length - lead.index) : o.index;
    if (!o.ap && !o.h24) {
      if (NIGHT_AFTER.test(after)) o.ap = 'pm';
      else if (MORNING_AFTER.test(after)) o.ap = 'am';
      const tail = (NIGHT_AFTER.exec(after) || MORNING_AFTER.exec(after));
      if (tail) o.length += tail[0].length;
    }
    // "-" only means "until" when it directly joins two times
    if (o.role === 'end' && /[-–][\s]*$/.test(before) && !/\d\s*(?:[ap]\.?m\.?)?\s*[-–]\s*$/i.test(before)) o.role = null;
    if (o.role === 'end' && /\bto\s*$/i.test(before) && !/\d\s*(?:[ap]\.?m\.?|hrs?)?\s*to\s*$/i.test(before) && !/\b(?:up|till|until)\s+to\s*$/i.test(before)) o.role = null;
  }
  return out.sort((a, b) => a.index - b.index);
}

// Turns a found time into minutes. `after` (minutes) makes an unclear "9" mean 9pm when 9am is too early.
function toMinutes(o, after = null) {
  if (o.h24) return o.h * 60 + o.m;
  if (o.ap) return ((o.h % 12) + (o.ap === 'pm' ? 12 : 0)) * 60 + o.m;
  const am = (o.h % 12) * 60 + o.m;
  const pm = am + 12 * 60;
  if (after != null) return am > after ? am : pm;
  return o.h >= 7 && o.h <= 11 ? am : o.h === 12 ? 12 * 60 + o.m : pm; // "at 3" means 3pm, "at 9" means 9am
}

// Picks the start and end time out of the message.
export function readTimes(t) {
  const times = findTimes(t);
  const notes = [];
  let startT = times.find((o) => o.role === 'start');
  let endT = times.find((o) => o.role === 'end' && o !== startT && (!startT || o.index > startT.index || o.cutFrom < startT.index));
  if (!startT) startT = times.find((o) => o !== endT && o.role !== 'end');
  if (startT && !endT) endT = times.find((o) => o !== startT && o.index > startT.index && o.role !== 'start');
  // a range where only the second time says am/pm: "9-12pm", "2 to 5pm", "9.30 till 1pm"
  if (startT && endT && !startT.ap && !startT.h24 && endT.ap) {
    const e = toMinutes(endT);
    const pm = ((startT.h % 12) + 12) * 60 + startT.m;
    const am = (startT.h % 12) * 60 + startT.m;
    startT.ap = endT.ap === 'pm' && pm < e ? 'pm' : 'am';
    if (startT.ap === 'am' && am >= e) startT.ap = 'pm';
  }
  let start = startT ? toMinutes(startT) : null;
  let end = endT ? toMinutes(endT, start) : null;
  if (start != null && end != null && end <= start) {
    if (!endT.ap && !endT.h24 && end + 12 * 60 < 24 * 60) end += 12 * 60;
    else if (!startT.ap && !startT.h24 && start >= 12 * 60) start -= 12 * 60;
    if (end <= start) {
      notes.push(`The end time (${fromMin(end)}) is before the start (${fromMin(start)}). If the job runs past midnight, split it into two jobs. End set to 23:59.`);
      end = 23 * 60 + 59;
    }
  }
  const used = [startT, endT].filter(Boolean);
  return { start, end, startT, endT, notes, spans: times.map((o) => [o.cutFrom, o.index + o.length - o.cutFrom]), all: times, used };
}

function findDate(t, today) {
  const lower = t.toLowerCase();
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(t);
  if (m) return { date: m[0], index: m.index, length: m[0].length };
  m = /\b(?:(\d{1,2})(?:st|nd|rd|th)?\s*(?:-|–|to)\s*)?(\d{1,2})(?:st|nd|rd|th)?[\s-]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:[\s-]*(\d{4}))?/i.exec(t);
  if (m) {
    const multi = m[1] && Number(m[1]) < Number(m[2]) ? Number(m[2]) - Number(m[1]) + 1 : 0;
    const index = m.index;
    m = Object.assign([m[0], multi ? m[1] : m[2], m[3], m[4]], { index, multi });
    const y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    let date = `${y}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    if (!m[3] && date < addDays(today, -30)) date = `${y + 1}${date.slice(4)}`;
    return { date, index: m.index, length: m[0].length, days: m.multi };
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
  if (d?.days > 1) hints.push(`This runs over ${d.days} days. It is booked on the first day (${prettyDate(d.date)}); copy the job for the other days.`);
  const tm = readTimes(t);
  let { start, end } = tm;
  tm.spans.forEach((sp) => cut.push(sp));
  hints.push(...tm.notes);
  const dur = /(?:\bfor\s+)?(?<![\d:.])(?:\d{1,2}(?:\.\d+)?\s*(?:-|–|to)\s*)?(\d{1,2}(?:\.\d+)?)\s*(?:hours?|hrs?)\b|\b(half[\s-]day|full[\s-]day|whole[\s-]day|all[\s-]day)\b/i.exec(t);
  let allDay = false;
  if (dur) {
    cut.push([dur.index, dur[0].length]);
    if (dur[1]) {
      const mins = Math.round(Number(dur[1]) * 60);
      if (start == null && end != null) start = Math.max(0, end - mins);
      if (start == null) start = toMin('09:00');
      end ??= start + mins;
    } else if (/half/i.test(dur[2])) {
      start ??= toMin('08:30');
      end ??= start + 4 * 60;
    } else {
      start ??= toMin('08:30');
      end ??= toMin('17:30');
    }
  }
  if (start == null && end == null) {
    start = toMin('08:30');
    end = toMin('17:30');
    hints.push('No time given: set to a full working day (08:30–17:30).');
  } else if (start == null) {
    start = end > toMin('09:30') ? toMin('08:30') : Math.max(0, end - 60);
    hints.push(`No start time given: set to ${fromMin(start)} (ends ${fromMin(end)} as you said).`);
  } else if (end == null) {
    const guess = /meeting|standby/i.test(t) ? 1 : 3;
    end = Math.min(start + guess * 60, 23 * 60 + 59);
    hints.push(`No end time given: estimated ${guess} hour${guess > 1 ? 's' : ''} (until ${fromMin(end)}).`);
  }
  if (end <= start) end = Math.min(start + 60, 23 * 60 + 59);

  let date = d?.date;
  if (!date) {
    date = (tm.startT ? start : end) > nowMin + 30 ? today : addDays(today, 1);
    if (dayOfWeek(date) === 0) date = addDays(date, 1);
    hints.push(`No date given: set to ${date === today ? 'today' : 'the next working day'} (${prettyDate(date)}).`);
  }

  // --- manpower
  let manpower = 0;
  let extra = 0;
  const mp = /\b(?:at\s+least|min(?:imum)?(?:\s+of)?|need(?:s|ed)?|require[sd]?|people\s+needed|manpower(?:\s+needed)?|pax\s+needed|total(?:\s+of)?)\s*:?\s*(?:\d{1,3}\s*(?:-|–|to)\s*)?(\d{1,3})\s*(more|additional|extra)?\b/i.exec(t)
    || /\b(?:\d{1,3}\s*(?:-|–|to)\s*)?(\d{1,3})\s*(more|additional|extra)?\s*(?:people|pax|men|manpower|workers|persons|staff|crew|guys)\b/i.exec(t);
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
  return { event, hints, unknownPeople, client, timesGiven: { start: !!tm.startT, end: !!tm.endT } };
}
