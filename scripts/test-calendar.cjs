// node --test scripts/test-calendar.cjs after npm run compile. No Google account needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { authorize, readCalendar } = require('../dist/calendar');
const client = { client_id: 'sample.apps.googleusercontent.com', client_secret: 'fixture' };
const nativeFetch = global.fetch;
test('desktop OAuth uses read-only access, rejects invalid state, exchanges PKCE code', async (t) => {
  let challenge;
  t.mock.method(global, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(opts.body.get('code'), 'example');
    assert.equal(
      createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),
      challenge
    );
    return Response.json({ refresh_token: 'fixture-token' });
  });
  const result = await authorize(JSON.stringify({ installed: client }), async (url) => {
    const q = new URL(url).searchParams;
    assert.equal(q.get('scope'), 'https://www.googleapis.com/auth/calendar.events.readonly');
    challenge = q.get('code_challenge');
    const callback = q.get('redirect_uri');
    assert.equal((await nativeFetch(callback + '?state=invalid&code=bad')).status, 400);
    await nativeFetch(callback + '?state=' + q.get('state') + '&code=example');
  });
  assert.equal(result.refresh_token, 'fixture-token');
});
test('primary calendar pagination, popup defaults, overrides, cancellation, all-day and timezone', async (t) => {
  const event = {
    id: '1',
    start: { dateTime: '2026-12-19T10:00:00+08:00' },
    end: { dateTime: '2026-12-19T11:00:00+08:00' },
  };
  const responses = [
    { access_token: 'example' },
    {
      defaultReminders: [{ method: 'popup', minutes: 15 }],
      items: [event, { ...event, id: '2', status: 'cancelled' }],
      nextPageToken: 'second',
    },
    {
      items: [
        {
          ...event,
          id: '3',
          reminders: {
            useDefault: false,
            overrides: [
              { method: 'popup', minutes: 5 },
              { method: 'email', minutes: 10 },
            ],
          },
        },
        {
          id: '4',
          start: { date: '2026-12-20' },
          end: { date: '2026-12-21' },
          reminders: { useDefault: false },
        },
      ],
    },
  ];
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (responses.length < 3) assert.equal(opts.headers.Authorization, 'Bearer example');
    if (responses.length === 1) assert.equal(new URL(url).searchParams.get('pageToken'), 'second');
    return Response.json(responses.shift());
  });
  const items = await readCalendar({ ...client, refresh_token: 'fixture' });
  assert.deepEqual(
    items.map((i) => i.id),
    ['g:1', 'g:3', 'g:4']
  );
  assert.deepEqual(
    items.map((i) => i.alarms),
    [[Date.parse('2026-12-19T01:45Z')], [Date.parse('2026-12-19T01:55Z')], []]
  );
  assert.equal(items[2].start, new Date(2026, 11, 20).getTime());
});
test('failed second page cannot replace cache with partial data', async (t) => {
  let i = 0;
  t.mock.method(
    global,
    'fetch',
    async () =>
      [
        Response.json({ access_token: 'fixture' }),
        Response.json({ nextPageToken: 'next' }),
        new Response(null, { status: 503 }),
      ][i++]
  );
  await assert.rejects(readCalendar({ ...client, refresh_token: 'fixture' }), /503/);
});
