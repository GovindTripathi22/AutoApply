function formatIcsUtcTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid ISO timestamp for calendar event: ${iso}`);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

export function buildIcsCalendarEvent(params: {
  uid: string;
  title: string;
  startIso: string;
  endIso: string;
  description?: string;
  location?: string;
}): string {
  const dtStamp = formatIcsUtcTimestamp(new Date().toISOString());
  const dtStart = formatIcsUtcTimestamp(params.startIso);
  const dtEnd = formatIcsUtcTimestamp(params.endIso);

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AutoApply//Inbox Tracker//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(params.uid)}@autoapply.local`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(params.title)}`,
    ...(params.description ? [`DESCRIPTION:${escapeIcsText(params.description)}`] : []),
    ...(params.location ? [`LOCATION:${escapeIcsText(params.location)}`] : []),
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  return lines.join('\r\n');
}

export async function createGoogleCalendarEvent(params: {
  accessToken: string;
  title: string;
  startIso: string;
  endIso: string;
  description?: string;
  location?: string;
  fetchFn?: typeof fetch;
}): Promise<{ id: string; htmlLink: string | null }> {
  const fetchFn = params.fetchFn ?? fetch;
  const response = await fetchFn(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        summary: params.title,
        description: params.description ?? '',
        location: params.location ?? '',
        start: { dateTime: new Date(params.startIso).toISOString() },
        end: { dateTime: new Date(params.endIso).toISOString() },
      }),
    }
  );

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`Google Calendar API error (${response.status}): ${errBody.slice(0, 240)}`);
  }

  const data = (await response.json()) as { id?: string; htmlLink?: string };
  if (!data.id) {
    throw new Error('Google Calendar API response did not include an event ID.');
  }

  return {
    id: data.id,
    htmlLink: data.htmlLink ?? null,
  };
}
