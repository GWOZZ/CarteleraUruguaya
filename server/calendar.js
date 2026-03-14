/**
 * Generate .ics content and Google Calendar links for screenings.
 */
const { VENUE_ADDRESSES } = require('./config');

/**
 * Pads date/time into a simple iCal DTSTART string: 20260308T190000
 */
function toIcsDateTime(date, time) {
  const d = date.replace(/-/g, '');
  const t = time ? time.replace(/:/g, '') + '00' : '000000';
  return `${d}T${t}`;
}

/**
 * Generate an .ics file content for a single screening.
 */
function generateICS({ title, venue, cinema, date, time, blurb }) {
  const dtStart = toIcsDateTime(date, time);
  // Assume ~2h screening
  const endDate = new Date(`${date}T${time || '00:00'}:00`);
  endDate.setHours(endDate.getHours() + 2);
  const dtEnd = [
    endDate.getFullYear().toString(),
    String(endDate.getMonth() + 1).padStart(2, '0'),
    String(endDate.getDate()).padStart(2, '0'),
  ].join('') + 'T' + [
    String(endDate.getHours()).padStart(2, '0'),
    String(endDate.getMinutes()).padStart(2, '0'),
    '00',
  ].join('');

  const uid = `${dtStart}-${title.replace(/\s/g, '')}@cartelerauruguaya`;
  const description = blurb ? blurb.replace(/\n/g, '\\n').substring(0, 500) : '';
  const address = VENUE_ADDRESSES[venue] || null;
  const location = address
    ? `${venue}, ${address}`
    : [venue, cinema].filter(Boolean).join(' — ');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CarteleraUruguaya//UY//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:🎬 ${title}`,
    `DESCRIPTION:${description}`,
    `LOCATION:${location}`,
    `UID:${uid}`,
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/**
 * Build a Google Calendar "add event" URL.
 */
function googleCalendarUrl({ title, venue, cinema, date, time, blurb }) {
  const dtStart = toIcsDateTime(date, time);
  const endDate = new Date(`${date}T${time || '00:00'}:00`);
  endDate.setHours(endDate.getHours() + 2);
  const dtEnd = [
    endDate.getFullYear().toString(),
    String(endDate.getMonth() + 1).padStart(2, '0'),
    String(endDate.getDate()).padStart(2, '0'),
  ].join('') + 'T' + [
    String(endDate.getHours()).padStart(2, '0'),
    String(endDate.getMinutes()).padStart(2, '0'),
    '00',
  ].join('');

  const address = VENUE_ADDRESSES[venue] || null;
  const location = address
    ? `${venue}, ${address}`
    : [venue, cinema].filter(Boolean).join(' — ');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `🎬 ${title}`,
    dates: `${dtStart}/${dtEnd}`,
    details: blurb ? blurb.substring(0, 500) : '',
    location,
    ctz: 'America/Montevideo',
  });

  return `https://www.google.com/calendar/render?${params.toString()}`;
}

module.exports = { generateICS, googleCalendarUrl };
