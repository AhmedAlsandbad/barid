'use strict';
// Meeting invites: read the calendar part of an email (iCalendar, RFC 5545) and write the
// short answer that tells the organizer yes, maybe or no (iTIP REPLY, RFC 5546).

/** Windows time-zone names that Outlook and Exchange put in invites, mapped to their usual city zone. */
const WINDOWS_ZONES = {
  'Arabian Standard Time': 'Asia/Dubai', 'Arab Standard Time': 'Asia/Riyadh', 'Egypt Standard Time': 'Africa/Cairo',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik', 'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris', 'Central Europe Standard Time': 'Europe/Budapest', 'E. Europe Standard Time': 'Europe/Chisinau',
  'Turkey Standard Time': 'Europe/Istanbul', 'Russian Standard Time': 'Europe/Moscow', 'India Standard Time': 'Asia/Kolkata',
  'Pakistan Standard Time': 'Asia/Karachi', 'Singapore Standard Time': 'Asia/Singapore', 'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo', 'AUS Eastern Standard Time': 'Australia/Sydney', 'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles',
  'Jordan Standard Time': 'Asia/Amman', 'Israel Standard Time': 'Asia/Jerusalem', 'South Africa Standard Time': 'Africa/Johannesburg',
  'UTC': 'UTC', 'Coordinated Universal Time': 'UTC'
};

function unfold(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');
}

function unescapeText(v) {
  return String(v || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
}

function escapeText(v) {
  return String(v || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** One content line into {name, params, value}; parameter values may be quoted. */
function parseLine(line) {
  let i = 0, inQuote = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ':' && !inQuote) break;
  }
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts = [];
  let cur = '';
  inQuote = false;
  for (const c of head) {
    if (c === '"') { inQuote = !inQuote; continue; }
    if (c === ';' && !inQuote) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  const params = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  return { name: parts[0].toUpperCase(), params, value, raw: line };
}

/** The offset of a time zone from UTC at a moment, in minutes, using the system's own zone data. */
function zoneOffset(zone, utcMs) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return (asUtc - utcMs) / 60000;
}

function validZone(z) {
  if (!z) return null;
  const name = WINDOWS_ZONES[z] || z.replace(/^\/[^/]+\/[^/]+\//, ''); // "/mozilla.org/.../Europe/Berlin"
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return name; } catch { return null; }
}

/** A DTSTART/DTEND value into a time: UTC ("Z"), a named zone (TZID), a whole day, or local time. */
function parseDate(prop) {
  if (!prop) return null;
  const v = prop.value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, z] = m;
  if (!hh || prop.params.VALUE === 'DATE') return { time: new Date(+y, +mo - 1, +d).getTime(), allDay: true };
  const wall = Date.UTC(+y, +mo - 1, +d, +hh, +mi, +(ss || 0));
  if (z) return { time: wall, allDay: false };
  const zone = validZone(prop.params.TZID);
  if (!zone) return { time: new Date(+y, +mo - 1, +d, +hh, +mi, +(ss || 0)).getTime(), allDay: false };
  // the wall-clock time in that zone: guess with the offset at that moment, then correct once for daylight-saving edges
  let t = wall - zoneOffset(zone, wall) * 60000;
  t = wall - zoneOffset(zone, t) * 60000;
  return { time: t, allDay: false };
}

function person(prop) {
  if (!prop) return null;
  const address = prop.value.replace(/^mailto:/i, '').trim().toLowerCase();
  const name = (prop.params.CN || '').replace(/^"|"$/g, '');
  return { name, address, status: (prop.params.PARTSTAT || 'NEEDS-ACTION').toUpperCase(), role: (prop.params.ROLE || '').toUpperCase() };
}

/**
 * Reads the first event of a calendar. Returns null when there is none.
 * { method, uid, sequence, summary, description, location, start, end, allDay, organizer, attendees, recurring, status, url, raw: {...} }
 */
function parseInvite(text) {
  const lines = unfold(text).split('\n').filter(Boolean).map(parseLine);
  let method = '';
  let inEvent = false, depth = 0, ev = null;
  for (const l of lines) {
    if (l.name === 'METHOD' && !inEvent) method = l.value.trim().toUpperCase();
    if (l.name === 'BEGIN' && l.value.toUpperCase() === 'VEVENT' && !ev) { inEvent = true; ev = { props: {}, attendees: [] }; continue; }
    if (!inEvent) continue;
    if (l.name === 'BEGIN') { depth++; continue; } // a VALARM inside the event
    if (l.name === 'END') { if (depth) { depth--; continue; } if (l.value.toUpperCase() === 'VEVENT') { inEvent = false; break; } }
    if (depth) continue;
    if (l.name === 'ATTENDEE') ev.attendees.push(l);
    else if (!ev.props[l.name]) ev.props[l.name] = l;
  }
  if (!ev || !ev.props.UID) return null;
  const p = ev.props;
  const start = parseDate(p.DTSTART);
  let end = parseDate(p.DTEND);
  if (!end && start) {
    const dur = p.DURATION && /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(p.DURATION.value.trim());
    const ms = dur ? (((+dur[1] || 0) * 7 + (+dur[2] || 0)) * 24 * 60 + (+dur[3] || 0) * 60 + (+dur[4] || 0)) * 60000 : (start.allDay ? 864e5 : 0);
    end = { time: start.time + ms, allDay: start.allDay };
  }
  const text2 = k => (p[k] ? unescapeText(p[k].value).trim() : '');
  return {
    method: method || 'PUBLISH',
    uid: p.UID.value.trim(),
    sequence: p.SEQUENCE ? parseInt(p.SEQUENCE.value, 10) || 0 : 0,
    summary: text2('SUMMARY'),
    description: text2('DESCRIPTION').slice(0, 2000),
    location: text2('LOCATION'),
    status: text2('STATUS').toUpperCase(),
    start: start ? start.time : null,
    end: end ? end.time : null,
    allDay: !!(start && start.allDay),
    recurring: !!p.RRULE,
    organizer: person(p.ORGANIZER),
    attendees: ev.attendees.map(person).filter(a => a && a.address),
    raw: { DTSTART: p.DTSTART && p.DTSTART.raw, DTEND: p.DTEND && p.DTEND.raw, ORGANIZER: p.ORGANIZER && p.ORGANIZER.raw, RECURRENCE_ID: p['RECURRENCE-ID'] && p['RECURRENCE-ID'].raw }
  };
}

function stamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Lines longer than 75 bytes are folded, as the format asks. */
function fold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ''; }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const ANSWERS = { yes: 'ACCEPTED', maybe: 'TENTATIVE', no: 'DECLINED' };

/** The calendar text that answers an invite for one attendee. */
function buildReply(invite, me, answer, now = Date.now()) {
  const partstat = ANSWERS[answer];
  if (!partstat) throw new Error('Unknown answer.');
  if (!invite || !invite.uid || !invite.organizer || !invite.organizer.address) throw new Error('This invite has no organizer to answer.');
  const cn = me.name ? `;CN="${String(me.name).replace(/"/g, '')}"` : '';
  const lines = [
    'BEGIN:VCALENDAR', 'PRODID:-//Barid//Barid Mail//EN', 'VERSION:2.0', 'METHOD:REPLY', 'BEGIN:VEVENT',
    `UID:${invite.uid}`,
    invite.raw.RECURRENCE_ID || null,
    `SEQUENCE:${invite.sequence || 0}`,
    `DTSTAMP:${stamp(now)}`,
    invite.raw.DTSTART || null,
    invite.raw.DTEND || null,
    invite.raw.ORGANIZER || `ORGANIZER:mailto:${invite.organizer.address}`,
    `ATTENDEE;PARTSTAT=${partstat}${cn}:mailto:${me.address}`,
    `SUMMARY:${escapeText(invite.summary)}`,
    'END:VEVENT', 'END:VCALENDAR'
  ].filter(Boolean);
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { parseInvite, buildReply, ANSWERS, unfold, zoneOffset };
