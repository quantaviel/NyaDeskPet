import { companionText } from './companion-locale';
export class CalendarError extends Error {}
import { createServer } from 'http';
import { randomBytes, createHash } from 'crypto';
import { once } from 'events';

export type Item = {
  id: string;
  title: string;
  start: number;
  end: number;
  allDay?: boolean;
  alarms: number[];
};
export type Client = { client_id: string; client_secret: string; refresh_token: string };
const scope = 'https://www.googleapis.com/auth/calendar.events.readonly';

async function token(fields: Record<string, string>) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new CalendarError(companionText('loginError'));
  return (await response.json()) as { refresh_token?: string; access_token: string };
}

export async function authorize(json: string, open: (url: string) => Promise<void>): Promise<Client> {
  const { client_id, client_secret } = JSON.parse(json)?.installed || {};
  if (
    typeof client_id !== 'string' ||
    !client_id.endsWith('.apps.googleusercontent.com') ||
    typeof client_secret !== 'string' ||
    !client_secret
  )
    throw new CalendarError(companionText('clientError'));
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('hex');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new CalendarError(companionText('callbackError'));
  const redirect_uri = 'http://127.0.0.1:' + address.port + '/';
  let timeout: NodeJS.Timeout | undefined;
  try {
    const code = await new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => reject(new CalendarError(companionText('timeout'))), 180000);
      server.on('request', (req, res) => {
        if (req.method !== 'GET' || !req.url?.startsWith('/?')) {
          res.writeHead(400).end();
          return;
        }
        const u = new URL(req.url, redirect_uri);
        if (u.pathname !== '/' || u.searchParams.get('state') !== state) {
          res.writeHead(400).end();
          return;
        }
        const value = u.searchParams.get('code');
        res
          .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          .end(companionText('callback'));
        if (value) resolve(value);
        else reject(Error(companionText('cancel')));
      });
      const query = new URLSearchParams({
        client_id,
        redirect_uri,
        state,
        scope,
        response_type: 'code',
        access_type: 'offline',
        prompt: 'consent',
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      open('https://accounts.google.com/o/oauth2/v2/auth?' + query).catch(reject);
    });
    const { refresh_token } = await token({
      client_id,
      client_secret,
      code,
      redirect_uri,
      code_verifier: verifier,
      grant_type: 'authorization_code',
    });
    if (!refresh_token) throw new CalendarError(companionText('refreshError'));
    return { client_id, client_secret, refresh_token };
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
  }
}

type Alarm = { method: string; minutes: number };
type Moment = { date?: string; dateTime?: string };
type Event = {
  id: string;
  status: string;
  summary?: string;
  start?: Moment;
  end?: Moment;
  reminders?: { useDefault: boolean; overrides?: Alarm[] };
};
type Page = { items?: Event[]; defaultReminders?: Alarm[]; nextPageToken?: string };

export async function readCalendar(client: Client, now = Date.now()): Promise<Item[]> {
  const { access_token } = await token({ ...client, grant_type: 'refresh_token' });
  const day = 86400000;
  const query = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '250',
    timeMin: new Date(now - day).toISOString(),
    timeMax: new Date(now + 30 * day).toISOString(),
    fields: 'nextPageToken,defaultReminders,items(id,status,summary,start,end,reminders)',
  });
  const entries = new Map<string, Item>();
  let defaults: Alarm[] = [];
  for (;;) {
    const response = await fetch(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events?' + query,
      { headers: { Authorization: 'Bearer ' + access_token }, signal: AbortSignal.timeout(20000) }
    );
    if (!response.ok) throw new CalendarError(companionText('apiError') + ' (' + response.status + ')');
    const page = (await response.json()) as Page;
    defaults = page.defaultReminders ?? defaults;
    for (const e of page.items || []) {
      if (!e.start || !e.end || e.status === 'cancelled') continue;
      const allDay = !!e.start.date;
      const start = Date.parse(e.start.dateTime || e.start.date + 'T00:00:00');
      const end = Date.parse(e.end.dateTime || e.end.date + 'T00:00:00');
      if (!Number.isFinite(start + end)) continue;
      const rules = e.reminders?.useDefault === false ? e.reminders.overrides || [] : defaults;
      const alarms = rules.filter((r) => r.method === 'popup').map((r) => start - r.minutes * 60000);
      entries.set(e.id, {
        id: 'g:' + e.id,
        title: e.summary || companionText('untitled'),
        start,
        end,
        allDay,
        alarms,
      });
    }
    if (!page.nextPageToken) return [...entries.values()];
    query.set('pageToken', page.nextPageToken);
  }
}
