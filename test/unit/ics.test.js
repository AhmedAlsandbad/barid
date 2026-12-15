'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ics = require('../../src/main/ics');

const OUTLOOK = [
  'BEGIN:VCALENDAR', 'METHOD:REQUEST', 'PRODID:Microsoft Exchange Server 2010', 'VERSION:2.0',
  'BEGIN:VTIMEZONE', 'TZID:Arabian Standard Time', 'BEGIN:STANDARD', 'DTSTART:16010101T000000', 'TZOFFSETFROM:+0400', 'TZOFFSETTO:+0400', 'END:STANDARD', 'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'ORGANIZER;CN="Haddad, Sara":mailto:Sara@Client.ae',
  'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Ahmed:mailto:ahmed@company.ae',
  'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Omar:mailto:omar@company.ae',
  'DESCRIPTION;LANGUAGE=en-US:Agenda:\\n1. Pricing\\, terms\\n2. Next steps',
  'UID:040000008200E00074C5B7101A82E00800000000',
  'SUMMARY;LANGUAGE=en-US:Q1 renewal review with a very long title that goes past the seventy',
  ' -five byte line limit',
  'DTSTART;TZID=Arabian Standard Time:20261216T100000',
  'DTEND;TZID=Arabian Standard Time:20261216T110000',
  'LOCATION;LANGUAGE=en-US:Room 4',
  'SEQUENCE:2',
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:REMINDER', 'TRIGGER;RELATED=START:-PT15M', 'END:VALARM',
  'END:VEVENT', 'END:VCALENDAR'
].join('\r\n');

test('an Outlook invite is read with its zone, folded title and people', () => {
  const inv = ics.parseInvite(OUTLOOK);
  assert.strictEqual(inv.method, 'REQUEST');
  assert.strictEqual(inv.summary, 'Q1 renewal review with a very long title that goes past the seventy-five byte line limit');
  assert.strictEqual(inv.start, Date.UTC(2026, 11, 16, 6, 0), '10:00 in Dubai is 06:00 UTC');
  assert.strictEqual(inv.end - inv.start, 3600e3);
  assert.strictEqual(inv.location, 'Room 4');
  assert.strictEqual(inv.description, 'Agenda:\n1. Pricing, terms\n2. Next steps', 'the alarm\'s DESCRIPTION does not replace the event\'s');
  assert.deepStrictEqual(inv.organizer, { name: 'Haddad, Sara', address: 'sara@client.ae', status: 'NEEDS-ACTION', role: '' });
  assert.strictEqual(inv.attendees.length, 2);
  assert.strictEqual(inv.attendees[1].status, 'ACCEPTED');
  assert.strictEqual(inv.sequence, 2);
});

test('UTC, named-zone, all-day and duration times', () => {
  const base = (lines) => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:x', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\n');
  assert.strictEqual(ics.parseInvite(base(['DTSTART:20260701T120000Z'])).start, Date.UTC(2026, 6, 1, 12));
  // summer time in London: 09:00 local is 08:00 UTC
  assert.strictEqual(ics.parseInvite(base(['DTSTART;TZID=Europe/London:20260701T090000'])).start, Date.UTC(2026, 6, 1, 8));
  const allDay = ics.parseInvite(base(['DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261226']));
  assert.ok(allDay.allDay);
  assert.strictEqual(Math.round((allDay.end - allDay.start) / 864e5), 2);
  const dur = ics.parseInvite(base(['DTSTART:20260701T120000Z', 'DURATION:PT1H30M']));
  assert.strictEqual(dur.end - dur.start, 90 * 60e3);
  assert.strictEqual(ics.parseInvite('BEGIN:VCALENDAR\nEND:VCALENDAR'), null, 'no event, no invite');
});

test('the answer names this attendee and keeps the event the organizer sent', () => {
  const inv = ics.parseInvite(OUTLOOK);
  const out = ics.buildReply(inv, { name: 'Ahmed', address: 'ahmed@company.ae' }, 'yes', Date.UTC(2026, 11, 15));
  const lines = ics.unfold(out).split(/\r?\n/);
  assert.ok(lines.includes('METHOD:REPLY'));
  assert.ok(lines.includes('UID:040000008200E00074C5B7101A82E00800000000'));
  assert.ok(lines.includes('SEQUENCE:2'));
  assert.ok(lines.includes('ATTENDEE;PARTSTAT=ACCEPTED;CN="Ahmed":mailto:ahmed@company.ae'));
  assert.ok(lines.includes('ORGANIZER;CN="Haddad, Sara":mailto:Sara@Client.ae'));
  assert.ok(lines.includes('DTSTART;TZID=Arabian Standard Time:20261216T100000'));
  assert.ok(out.split('\r\n').every(l => Buffer.byteLength(l) <= 75), 'long lines are folded');
  assert.match(ics.buildReply(inv, { address: 'a@b.c' }, 'maybe'), /PARTSTAT=TENTATIVE:mailto:a@b\.c/);
  assert.match(ics.buildReply(inv, { address: 'a@b.c' }, 'no'), /PARTSTAT=DECLINED/);
  assert.throws(() => ics.buildReply(inv, { address: 'a@b.c' }, 'sure'));
  assert.throws(() => ics.buildReply({ ...inv, organizer: null }, { address: 'a@b.c' }, 'yes'));
});
