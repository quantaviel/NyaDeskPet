const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Speaker, localLine } = require('../dist/reminder-voice');
const now = Date.now();
const r = { key: 'one', title: '会议', start: now, when: now, snoozed: false, allDay: false };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const model = {
  getPrimaryInstanceId: () => 'demo',
  getCharacterInfo: () => ({ useCustom: true, name: '米粒', personality: '温柔' }),
};
test('local lines distinguish advance, due and snooze', () => {
  assert.match(localLine({ ...r, start: now + 900000 }, now), /还有15分钟/);
  assert.match(localLine(r, now), /会议时间/);
  assert.match(localLine({ ...r, snoozed: true }, now), /刚才/);
});
test('opt-in only, one request, custom persona, plain response', async () => {
  let calls = 0,
    updates = 0;
  const s = new Speaker(
    {
      ...model,
      callProvider: async (id, req) => {
        calls++;
        assert.equal(id, 'primary');
        assert.match(req.systemPrompt, /米粒，温柔/);
        assert.equal(req.tools, undefined);
        return { text: '开会啦，我替你看家！' };
      },
    },
    () => updates++
  );
  assert.equal(s.speak(r, false, now), '');
  assert.equal(calls, 0);
  s.speak(r, true, now);
  s.speak(r, true, now);
  await tick();
  assert.equal(s.speak(r, true, now), '开会啦，我替你看家！');
  assert.equal(updates, 1);
  assert.equal(calls, 1);
});
test('dismissal, slow reply and failures do not replace the local line', async () => {
  let updates = 0;
  for (const mode of ['dismiss', 'slow', 'fail', 'invalid']) {
    const s = new Speaker(
      {
        ...model,
        callProvider: async () => {
          if (mode === 'fail') throw Error('offline');
          return { text: mode === 'invalid' ? '<b>test</b>' : 'test' };
        },
      },
      () => updates++
    );
    s.speak(r, true, mode === 'slow' ? now - 7000 : now);
    if (mode === 'dismiss') s.speak(undefined, true, now);
    await tick();
  }
  assert.equal(updates, 0);
});
