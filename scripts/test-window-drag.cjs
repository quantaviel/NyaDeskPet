// Run with electron scripts/test-window-drag.cjs. No OS cursor movement.
const { app, screen } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'nya-drag-')));
app.setAppPath(path.resolve(__dirname, '..'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
setTimeout(() => app.exit(2), 25000);
app.once('browser-window-created', (_, win) => {
  const wc = win.webContents;
  const run = (js) => wc.executeJavaScript(js);
  const model = () => run('[live2dManager.model.x,live2dManager.model.y]');
  const input = async (type, x, y) => {
    const bounds = win.getBounds();
    wc.sendInputEvent({
      type,
      x,
      y,
      globalX: bounds.x + x,
      globalY: bounds.y + y,
      button: 'left',
      clickCount: 1,
      modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'],
    });
    await wait(type === 'mouseDown' ? 15 : 130);
  };
  wc.once('did-finish-load', async () => {
    try {
      for (let i = 0; i < 40 && !(await run('!!window.live2dManager?.model')); i++) await wait(250);
      await wait(800);
      win.focus();
      const before = win.getBounds(),
        pose = await model();
      await run('window.taps=0;live2dManager.tap=()=>window.taps++;true');
      await input('mouseDown', 200, 240);
      await input('mouseMove', 199, 241);
      assert.deepEqual(win.getBounds(), before);
      await input('mouseUp', 199, 241);
      assert.equal(await run('window.taps'), 1);
      await input('mouseDown', 200, 240);
      await input('mouseMove', 100, 200);
      await input('mouseUp', 200, 240);
      const after = win.getBounds();
      console.log(before, after);
      assert.ok(Math.abs(after.x - before.x + 100) <= 2 && Math.abs(after.y - before.y + 40) <= 2);
      const checkAnchor = async () => {
        const bounds = win.getBounds();
        assert.ok(
          Math.abs(bounds.width - before.width) <= 2 && Math.abs(bounds.height - before.height) <= 2
        );
        const current = await model();
        assert.ok(current.every((v, i) => Math.abs(v - pose[i]) <= 1));
      };
      await checkAnchor();
      assert.equal(await run('window.taps'), 1);
      await input('mouseMove', 175, 250);
      assert.deepEqual(win.getBounds(), after);
      for (let i = 0; i < 5; i++) {
        await input('mouseDown', 200, 240);
        await input('mouseMove', i % 2 ? 236 : 164, 240);
        await input('mouseUp', 200, 240);
        await checkAnchor();
      }
      console.log('after 6 drags', win.getBounds(), await model());
      // Simulate screen coordinates in the main process without moving the user's pointer.
      const cursor = screen.getCursorScreenPoint;
      const ignoreMouse = win.setIgnoreMouseEvents.bind(win);
      let ignoring = false;
      win.setIgnoreMouseEvents = (ignore, options) => {
        ignoring = ignore;
        ignoreMouse(ignore, options);
      };
      const point = { x: win.getBounds().x + 200, y: win.getBounds().y + 250 };
      screen.getCursorScreenPoint = () => point;
      await run('window.app.toggleUI();dialogueManager.showDialogue("Caption",5000,false)');
      await wait(600);
      assert.equal(ignoring, false, 'model should receive clicks');
      assert.equal(await run('document.querySelector("#pet-line").textContent'), 'Caption');
      point.x -= 170;
      await wait(300);
      assert.equal(ignoring, true, 'empty canvas must pass through clicks');
      await run('window.app.toggleUI()');
      await wait(200);
      assert.equal(ignoring, false);
      screen.getCursorScreenPoint = cursor;
      win.setIgnoreMouseEvents = ignoreMouse;
      if (screen.getAllDisplays().length > 1) {
        await run("window.electronAPI.agenda.send('enter')");
        await wait(700);
        const full = win.getBounds(),
          fixed = await model();
        await input('mouseDown', 360, 280);
        await input('mouseMove', 320, 200);
        await input('mouseUp', 320, 200);
        assert.deepEqual(win.getBounds(), full);
        assert.deepEqual(await model(), fixed);
      }
      console.log('PASS drag');
      app.exit(0);
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  });
});
require('../dist/main.js');
