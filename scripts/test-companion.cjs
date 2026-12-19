// Run from the project root with electron scripts/test-companion.cjs
const { app, screen } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(app.getPath('temp'), 'nya-test-'));
app.setPath('userData', profile);
app.setAppPath(path.resolve(__dirname, '..'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
setTimeout(() => app.exit(2), 50000);
app.once('browser-window-created', (_, win) => {
  const wc = win.webContents;
  wc.setAudioMuted(true);
  wc.on('render-process-gone', (_, details) => {
    console.error(details);
    app.exit(3);
  });
  wc.on('console-message', (_, level, message) => {
    if (level === 3) console.log(message.slice(0, 200));
  });
  const run = (js) => wc.executeJavaScript(js);
  const send = (op, value = '', time = 0) =>
    run(
      'window.electronAPI.agenda.send(' + [op, value, time].map((v) => JSON.stringify(v)).join(',') + ')'
    );
  const shot = async (name) => {
    const image = await wc.capturePage();
    fs.writeFileSync(path.join(profile, name + '.png'), image.resize({ width: 800 }).toPNG());
  };
  wc.once('did-finish-load', async () => {
    try {
      console.log('profile', profile);
      const other = screen.getAllDisplays().find((d) => d.id !== screen.getPrimaryDisplay().id);
      await run("window.i18nManager.setLocale('en-US')");
      await wait(200);
      assert.equal(await run('document.querySelector("#agenda-close").textContent'), 'Close');
      await run("window.i18nManager.setLocale('zh-CN')");
      const compact = process.argv.includes('--compact');
      if (!compact) assert.ok(other, 'connect a second screen');
      const direct = process.argv.includes('--companion');
      const original = direct ? undefined : win.getBounds();
      if (!direct && !compact) await send('enter');
      await wait(5000);
      console.log(win.getBounds());
      if (compact) assert.ok(original.width < 410 && original.height < 610);
      else assert.deepEqual(win.getBounds(), other.bounds);
      assert.equal(await run('document.body.classList.contains("companion")'), !compact);
      assert.ok(await run('!!window.live2dManager.model'));
      await send('create', '阅读时间', Date.now() + 3600000);
      const { dialog, shell } = require('electron');
      const json = path.join(profile, 'fake.json');
      fs.writeFileSync(
        json,
        JSON.stringify({
          installed: { client_id: 'demo.apps.googleusercontent.com', client_secret: 'demo' },
        })
      );
      dialog.showOpenDialog = async () => ({ filePaths: [json] });
      const realFetch = global.fetch;
      shell.openExternal = async (url) => {
        const query = new URL(url).searchParams;
        await realFetch(query.get('redirect_uri') + '?state=' + query.get('state') + '&code=mock');
      };
      const example = {
        id: 'example',
        summary: '模拟会议',
        start: { dateTime: new Date(Date.now() + 1800000).toISOString() },
        end: { dateTime: new Date(Date.now() + 3600000).toISOString() },
      };
      let events = [example];
      global.fetch = async (url) =>
        String(url).includes('oauth2.googleapis.com')
          ? Response.json({ refresh_token: 'mock-private-token', access_token: 'test' })
          : Response.json({ items: events });
      await send('connect');
      await wait(200);
      const hasMeeting =
        'document.querySelector("' +
        (compact ? '#agenda-next' : '#day-list') +
        '").textContent.includes("模拟会议")';
      assert.ok(
        await run(hasMeeting),
        await run('document.querySelector("#agenda-status").textContent')
      );
      assert.ok(
        !fs.readFileSync(path.join(profile, 'companion.json'), 'utf8').includes('mock-private-token')
      );
      if (compact) {
        await shot('small');
        await run('document.querySelector("#agenda-next").click()');
        await wait(250);
        assert.ok(
          await run(
            '!document.querySelector("#agenda-panel").hidden && document.querySelector("#agenda-list").textContent.includes("模拟会议")'
          )
        );
        await shot('small-panel');
        await run('document.querySelector("#agenda-close").click()');
      }
      events = [];
      await send('refresh');
      await wait(200);
      assert.ok(!(await run(hasMeeting)));
      await send('disconnect');
      global.fetch = realFetch;
      await send('voice', 'provider');
      await run(`
        window.peaks=[];
        const pet=window.live2dManager;
        window.monitor=setInterval(()=>window.peaks.push(pet.lipSyncValue),20);
        true`);
      await send('create', '起身休息一下', Date.now() + 2300);
      await wait(250);
      await shot('day');
      await wait(3300);
      assert.equal(await run('document.querySelector("#agenda-title").textContent'), '起身休息一下');
      assert.match(await run('document.querySelector("#agenda-line").textContent'), /伸个懒腰/);
      {
        for (let i = 0; i < 40; i++) {
          if (await run('Math.max(...window.peaks)>.12')) break;
          await wait(200);
        }
        const stats =
          await run(`[Math.max(...window.peaks),live2dManager.currentMotion,live2dManager.currentExpression,
          document.querySelector('#speech-status').textContent,live2dManager.lipSyncParams]`);
        console.log('voice', stats);
        assert.ok(stats[0] > 0.12);
        assert.equal(stats[1], 'Default[1]');
        assert.equal(stats[2], 'exp_02');
      }
      await shot('alert');
      {
        await run('document.querySelector("#speech-toggle").click()');
        await wait(400);
        assert.ok(
          await run(
            'live2dManager.lipSyncValue<.05 && document.querySelector("#speech-toggle").textContent==="重播"'
          )
        );
        await run('window.peaks=[]; document.querySelector("#speech-toggle").click()');
        for (let i = 0; i < 40; i++) {
          if (await run('Math.max(...window.peaks)>.12')) break;
          await wait(200);
        }
        assert.ok(await run('Math.max(...window.peaks)>.12'));
      }
      await run('document.querySelector("#agenda-later").click()');
      await wait(300);
      assert.ok(await run('document.querySelector("#agenda-alert").hidden'));
      {
        assert.ok(
          await run('live2dManager.lipSyncValue<.05 && live2dManager.currentExpression==="exp_01"')
        );
        await run('clearInterval(window.monitor)');
      }
      const data = () => JSON.parse(fs.readFileSync(path.join(profile, 'companion.json')));
      assert.ok(Object.values(data().actions)[0] > Date.now() + 590000);
      await send('create', '第二条', Date.now() + 900);
      await wait(2200);
      await run('document.querySelector("#agenda-done").click()');
      await wait(300);
      assert.equal(data().local.length, 2);
      if (compact) {
        assert.deepEqual(win.getBounds(), original);
        console.log('PASS compact');
        app.exit(0);
        return;
      }
      await run('document.querySelector("#day-manage").click()');
      await wait(300);
      await shot('manage');
      await send('exit');
      await wait(700);
      const restored = win.getBounds();
      if (original)
        for (const key of Object.keys(original)) assert.ok(Math.abs(restored[key] - original[key]) <= 1);
      assert.ok(restored.width < 500 && restored.height < 700);
      await send('enter');
      await wait(450);
      await send('exit');
      await wait(450);
      assert.deepEqual(win.getBounds(), restored);
      console.log('PASS');
      app.exit(0);
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  });
});
// Simulate a TTS provider using a mono test tone. No network or system voices.
const { AgentHandler } = require('../dist/agent/handler');
const sampleRate = 16000;
const pcm = Buffer.alloc(44 + sampleRate * 2 * 5);
pcm.write('RIFF');
pcm.writeUInt32LE(pcm.length - 8, 4);
pcm.write('WAVEfmt ', 8);
pcm.writeUInt32LE(16, 16);
pcm.writeUInt16LE(1, 20);
pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(sampleRate, 24);
pcm.writeUInt32LE(sampleRate * 2, 28);
pcm.writeUInt16LE(2, 32);
pcm.writeUInt16LE(16, 34);
pcm.write('data', 36);
pcm.writeUInt32LE(pcm.length - 44, 40);
for (let i = 44; i < pcm.length; i += 2) pcm.writeInt16LE(Math.round(6000 * Math.sin(i * 0.08)), i);
AgentHandler.prototype.getPrimaryTTSProvider = () => ({
  synthesize: async () => ({ audio: pcm, mimeType: 'audio/wav' }),
});
require('electron').Notification.isSupported = () => false;
require('../dist/main.js');
