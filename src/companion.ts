import { companionText, setCompanionLocale } from './companion-locale';
import {
  app,
  BrowserWindow,
  dialog,
  IpcMainEvent,
  IpcMainInvokeEvent,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  shell,
} from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { authorize, CalendarError, Client, Item, readCalendar } from './calendar';
import { randomUUID } from 'crypto';
import type { AgentHandler } from './agent/handler';
import { localLine, Speaker } from './reminder-voice';
import { Announcement, VoiceMode } from './reminder-audio';

type Data = {
  voice?: VoiceMode;
  aiReminders?: boolean;
  display?: number;
  local: Item[];
  google: Item[];
  auth?: string;
  synced?: number;
  actions: Record<string, number>;
};
const file = () => path.join(app.getPath('userData'), 'companion.json');
let data: Data = { local: [], google: [], actions: {} };
let busy = false,
  error = '',
  panel = false;
let windowRef: BrowserWindow;
let active = false;
let lastDue = '';
let timer: NodeJS.Timeout;
let regular: Electron.Rectangle;
let grabOffset: Electron.Rectangle | undefined;
let dragSize: Electron.Size | undefined;
let speaker: Speaker;
let announcement: Announcement;
let rendererReady = false;
let replay = 0;

function save(next: Data) {
  fs.writeFileSync(file() + '.tmp', JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(file() + '.tmp', file());
  data = next;
}
function pending(now: number) {
  const result = [];
  for (const item of [...data.local, ...data.google]) {
    for (const at of item.alarms) {
      const key = item.id + ':' + at;
      const when = data.actions[key] ?? at;
      if (
        when > 0 &&
        when <= now &&
        (item.id.startsWith('l:') || (when > now - 86400000 && (item.end > now || when !== at)))
      )
        result.push({
          key,
          title: item.title,
          when,
          start: item.start,
          snoozed: when !== at,
          allDay: !!item.allDay,
        });
    }
  }
  return result.sort((a, b) => a.when - b.when);
}
function update() {
  if (!rendererReady || !windowRef || windowRef.isDestroyed()) return;
  const now = Date.now();
  const due = pending(now)[0];
  const generated = speaker.speak(due, !!data.aiReminders, now);
  const line = generated || (due ? localLine(due, now) : '');
  const items = [
    ...data.local.map((i) => ({ ...i, start: data.actions[i.id + ':' + i.start] || i.start })),
    ...data.google.filter((i) => i.end > now),
  ].sort((a, b) => a.start - b.start);
  const voice = data.voice === 'provider' ? 'provider' : 'off';
  const speechId =
    due && voice !== 'off' ? JSON.stringify([due.key, due.when, due.title, voice, replay]) : '';
  windowRef.webContents.send('companion-state', {
    active,
    panel,
    items,
    due,
    busy,
    error,
    line,
    voice,
    speechId,
    aiReminders: !!data.aiReminders,
    connected: !!data.auth,
    synced: data.synced,
    available: !!secondary(),
  });
  void announcement.update(speechId, voice, due ? speaker.words(due.title, line) : Promise.resolve(''));
  if (
    due &&
    lastDue !== due.key &&
    (!active || !windowRef.isVisible() || windowRef.isMinimized()) &&
    Notification.isSupported()
  ) {
    const note = new Notification({ title: due.title, body: line });
    note.on('click', () => {
      windowRef.webContents.send('reveal-pet-ui');
      windowRef.show();
      update();
    });
    note.show();
  }
  lastDue = due?.key || '';
}
function secondary() {
  const primary = screen.getPrimaryDisplay().id;
  const choices = screen.getAllDisplays().filter((d) => d.id !== primary);
  return choices.find((d) => d.id === data.display) || choices[0];
}
function place() {
  grabOffset = undefined;
  if (!windowRef || windowRef.isDestroyed()) return;
  const display =
    data.display !== undefined &&
    screen.getAllDisplays().find((d) => d.id === data.display && d.id !== screen.getPrimaryDisplay().id);
  if (display) {
    if (!active) {
      const bounds = windowRef.getBounds();
      // Fractional DPI can round the restored frame outwards. Keep a stable baseline.
      if (
        !regular ||
        (Object.keys(bounds) as (keyof Electron.Rectangle)[]).some(
          (k) => Math.abs(bounds[k] - regular[k]) > 1
        )
      )
        regular = bounds;
    }
    active = true;
    windowRef.setResizable(true);
    windowRef.setBounds(display.bounds);
    windowRef.setResizable(false);
    windowRef.setIgnoreMouseEvents(false);
  } else if (active) {
    active = false;
    windowRef.setResizable(true);
    const primary = screen.getPrimaryDisplay().workArea;
    windowRef.setBounds(
      screen
        .getAllDisplays()
        .some(
          (d) =>
            regular.x >= d.bounds.x &&
            regular.x < d.bounds.x + d.bounds.width &&
            regular.y >= d.bounds.y &&
            regular.y < d.bounds.y + d.bounds.height
        )
        ? regular
        : { ...regular, x: primary.x + 20, y: primary.y + 20 }
    );
  }
  update();
}
export function setCompanion(on: boolean) {
  const target =
    secondary() || screen.getAllDisplays().find((d) => d.id !== screen.getPrimaryDisplay().id);
  save({ ...data, display: on ? target?.id : undefined });
  panel = false;
  place();
  if (!windowRef.webContents.isLoading() && windowRef.webContents.getURL()) windowRef.showInactive();
}
export function openAgenda() {
  panel = true;
  windowRef.webContents.send('reveal-pet-ui');
  windowRef.show();
  update();
}
function encryptedAvailable() {
  return (
    safeStorage.isEncryptionAvailable() &&
    !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  );
}
async function sync(connect = false) {
  if (busy || (!connect && !data.auth)) return;
  busy = true;
  error = '';
  update();
  try {
    if (!encryptedAvailable()) throw new CalendarError(companionText('storage'));
    if (connect) {
      const choice = await dialog.showOpenDialog(windowRef, {
        title: companionText('choose'),
        properties: ['openFile'],
        filters: [{ name: 'OAuth', extensions: ['json'] }],
      });
      if (choice.canceled) return;
      const client = await authorize(fs.readFileSync(choice.filePaths[0], 'utf8'), (url) =>
        shell.openExternal(url)
      );
      const auth = safeStorage.encryptString(JSON.stringify(client)).toString('base64');
      save({ ...data, auth, synced: undefined, google: [], actions: localActions() });
    }
    const client: Client = JSON.parse(safeStorage.decryptString(Buffer.from(data.auth!, 'base64')));
    const google = await readCalendar(client);
    const actions = localActions();
    for (const item of google)
      for (const at of item.alarms) {
        const key = item.id + ':' + at;
        if (data.actions[key] !== undefined) actions[key] = data.actions[key];
      }
    save({ ...data, google, actions, synced: Date.now() });
  } catch (e) {
    error =
      e instanceof SyntaxError
        ? companionText('jsonError')
        : e instanceof CalendarError
          ? e.message
          : companionText('syncError');
  } finally {
    busy = false;
    update();
  }
}
function localActions() {
  return Object.fromEntries(Object.entries(data.actions).filter(([k]) => k.startsWith('l:')));
}
function remove(id: string) {
  save({
    ...data,
    local: data.local.filter((i) => i.id !== id),
    actions: Object.fromEntries(Object.entries(data.actions).filter(([k]) => !k.startsWith(id + ':'))),
  });
}
export function installCompanion(getWindow: () => BrowserWindow | null, model: AgentHandler) {
  const drag = (event: IpcMainEvent, phase: string, x: number, y: number) => {
    const win = getWindow();
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      active ||
      win.isFullScreen()
    )
      return;
    if (phase === 'end') {
      grabOffset = undefined;
      return;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (phase === 'start') {
      const bounds = win.getBounds();
      // Repeated getBounds -> setPosition conversions can inflate a window at fractional DPI.
      if (
        !dragSize ||
        Math.abs(bounds.width - dragSize.width) > 2 ||
        Math.abs(bounds.height - dragSize.height) > 2
      )
        dragSize = { width: bounds.width, height: bounds.height };
      grabOffset = { x: x - bounds.x, y: y - bounds.y, ...dragSize };
    } else if (phase === 'move' && grabOffset) {
      const left = Math.round(x - grabOffset.x),
        top = Math.round(y - grabOffset.y);
      const bounds = win.getBounds();
      if (left !== bounds.x || top !== bounds.y)
        win.setBounds({ x: left, y: top, width: grabOffset.width, height: grabOffset.height }, false);
    }
  };
  speaker = new Speaker(model, update);
  announcement = new Announcement(model, (id, audio) => {
    if (!windowRef.isDestroyed())
      windowRef.webContents.send('agenda-audio', id, audio?.toString('base64') ?? null);
  });
  if (fs.existsSync(file())) data = JSON.parse(fs.readFileSync(file(), 'utf8'));
  const handle = async (event: IpcMainInvokeEvent, op: string, value: string, time: number) => {
    if (event.sender !== getWindow()?.webContents || event.senderFrame !== event.sender.mainFrame)
      return;
    try {
      switch (op) {
        case 'state':
          setCompanionLocale(value);
          rendererReady = true;
          break;
        case 'voice':
          if (value === 'provider' && !model.getPrimaryTTSProvider()) return companionText('noVoice');
          if (value === 'off' || value === 'provider') save({ ...data, voice: value });
          break;
        case 'replay':
          replay++;
          break;
        case 'aiReminders':
          if (value === 'on' && !model.getPrimaryInstanceId()) return companionText('noModel');
          save({ ...data, aiReminders: value === 'on' });
          break;
        case 'enter':
          setCompanion(true);
          break;
        case 'exit':
          setCompanion(false);
          break;
        case 'panel':
          panel = value === 'open';
          break;
        case 'create': {
          if (!value.trim() || value.length > 120 || !Number.isSafeInteger(time) || time <= Date.now())
            return companionText('invalid');
          const item = {
            id: 'l:' + randomUUID(),
            title: value.trim(),
            start: time,
            end: time,
            alarms: [time],
          };
          save({ ...data, local: [...data.local, item] });
          break;
        }
        case 'remove':
          remove(value);
          break;
        case 'done':
        case 'later': {
          if (!pending(Date.now()).some((d) => d.key === value)) break;
          if (op === 'done' && value.startsWith('l:')) remove(value.slice(0, value.lastIndexOf(':')));
          else
            save({
              ...data,
              actions: { ...data.actions, [value]: op === 'done' ? 0 : Date.now() + 600000 },
            });
          break;
        }
        case 'connect':
          await sync(true);
          break;
        case 'refresh':
          await sync();
          break;
        case 'disconnect':
          if (!busy) {
            save({ ...data, google: [], auth: undefined, synced: undefined, actions: localActions() });
            error = '';
          }
          break;
      }
      update();
    } catch {
      return companionText('dataError');
    }
    return;
  };
  screen.on('display-added', place);
  screen.on('display-removed', place);
  screen.on('display-metrics-changed', place);
  powerMonitor.on('resume', () => {
    place();
    void sync();
  });
  let minute = Math.floor(Date.now() / 60000);
  timer = setInterval(() => {
    const current = Math.floor(Date.now() / 60000);
    if (current !== minute || pending(Date.now())[0]?.key !== (lastDue || undefined)) update();
    minute = current;
  }, 1000);
  const poll = setInterval(() => void sync(), 180000);
  app.once('before-quit', () => {
    clearInterval(timer);
    clearInterval(poll);
  });
  return { drag, handle };
}
export function attachCompanion(win: BrowserWindow) {
  windowRef = win;
  if (process.argv.includes('--compact')) setCompanion(false);
  else if (process.argv.includes('--companion') && secondary()) setCompanion(true);
  else place();
  win.webContents.on('did-start-loading', () => {
    rendererReady = false;
    void announcement.update('', 'off', Promise.resolve(''));
  });
  win.webContents.on('did-finish-load', () => void sync());
}
