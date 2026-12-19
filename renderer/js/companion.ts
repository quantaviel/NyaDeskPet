import { ReminderPlayback } from './reminder-playback.js';
import type { AgendaView as View, AgendaItem as Item } from '../types/global';

export function initializeCompanion() {
  const $ = (id: string) => document.getElementById(id)!;
  const locale = () => window.i18nManager.getLocale();
  let state: View;
  const bridge = window.electronAPI.agenda;
  const voice = $('agenda-voice') as HTMLSelectElement;
  let reminderUntil = 0;
  let reminderPlaying = false;
  let canStop = false;
  voice.onchange = async () => {
    if (!(await send('voice', voice.value))) voice.value = state.voice;
  };
  const playback = new ReminderPlayback((message) => {
    reminderPlaying = message === 'playing';
    if (reminderPlaying) reminderUntil = Date.now() + 6000;
    const messages: Record<string, string> = {
      playing: window.i18nManager.t('companion.playing'),
      preparing: window.i18nManager.t('companion.preparing'),
      chatBusy: window.i18nManager.t('companion.chatBusy'),
      audioError: window.i18nManager.t('companion.audioError'),
      voiceError: window.i18nManager.t('companion.voiceError'),
    };
    $('speech-status').textContent = messages[message] || '';
    canStop = reminderPlaying || message === 'preparing';
    $('speech-toggle').textContent = canStop
      ? window.i18nManager.t('companion.stop')
      : window.i18nManager.t('companion.replay');
  });
  bridge.audio(
    (id, encoded) =>
      void playback.play(id, encoded ? Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)) : null)
  );
  $('speech-toggle').onclick = () => {
    if (canStop) playback.stop();
    else void send('replay');
  };
  const ai = $('agenda-ai') as HTMLInputElement;
  ai.onchange = async () => {
    if (!(await send('aiReminders', ai.checked ? 'on' : 'off'))) ai.checked = state.aiReminders;
  };
  const time = $('agenda-time') as HTMLInputElement;
  const title = $('agenda-name') as HTMLInputElement;
  const clock = () =>
    new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const date = () =>
    new Intl.DateTimeFormat(locale(), { month: 'long', day: 'numeric', weekday: 'long' });
  function resetTime() {
    const d = new Date(Date.now() + 3600000);
    time.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  resetTime();
  async function send(op: string, value?: string, when?: number) {
    const error = await bridge.send(op, value, when);
    $('agenda-error').textContent = error || '';
    return !error;
  }
  $('agenda-form').onsubmit = async (event) => {
    event.preventDefault();
    if (await send('create', title.value, new Date(time.value).getTime())) {
      title.value = '';
      resetTime();
    }
  };
  $('agenda-next').onclick =
    $('day-manage').onclick =
    $('agenda-launch').onclick =
      () => send('panel', 'open');
  $('agenda-close').onclick = () => send('panel', 'close');
  $('agenda-mode').onclick = () => send(state.active ? 'exit' : 'enter');
  $('day-exit').onclick = () => send('exit');
  for (const op of ['refresh', 'connect', 'disconnect', 'done', 'later']) {
    $('agenda-' + op).onclick = () => send(op, state.due?.key);
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state) {
      if (state.panel) void send('panel', 'close');
      else if (state.active) void send('exit');
    }
  });

  function itemTime(item: Item) {
    const d = new Date(item.start);
    return (
      (d.toDateString() === new Date().toDateString()
        ? window.i18nManager.t('companion.today')
        : d.getMonth() + 1 + '/' + d.getDate()) +
      ' ' +
      (item.allDay ? window.i18nManager.t('companion.allDay') : clock().format(d))
    );
  }
  function list(id: string, items: Item[], edit = false) {
    const box = $(id);
    box.replaceChildren();
    if (!items.length) box.textContent = window.i18nManager.t('companion.empty');
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'agenda-row';
      const label = document.createElement('small');
      label.textContent = itemTime(item);
      const text = document.createElement('span');
      text.textContent = item.title;
      text.title = item.title;
      row.append(label, text);
      if (item.id.startsWith('g:')) {
        const source = document.createElement('small');
        source.textContent = 'Google';
        row.append(source);
      } else if (edit) {
        const del = document.createElement('button');
        del.textContent = window.i18nManager.t('companion.remove');
        del.onclick = () => send('remove', item.id);
        row.append(del);
      }
      box.append(row);
    }
  }
  function tick() {
    $('day-clock').textContent = clock().format(new Date());
    $('day-date').textContent = date().format(new Date());
    if (!state) return;
    const now = Date.now();
    const items = state.items.filter((i) => i.id.startsWith('l:') || i.end > now);
    if (state.active) list('day-list', items.slice(0, 3));
    else {
      const next = items.find((i) => !i.allDay && i.start >= now) || items[0];
      $('agenda-next-time').textContent = next ? itemTime(next) : '';
      $('agenda-next-name').textContent = next?.title || window.i18nManager.t('companion.next');
      $('agenda-next').title = next
        ? itemTime(next) + ' ' + next.title
        : window.i18nManager.t('companion.nextHint');
    }
  }
  bridge.listen((s) => {
    if (
      s.due &&
      (s.due.key !== state?.due?.key || s.line !== state?.line || s.speechId !== state?.speechId)
    )
      reminderUntil = Date.now() + 10000;
    const stateBeforeSpeech = state?.speechId;
    const changed = state?.active !== s.active;
    state = s;
    document.body.classList.toggle('companion', s.active);
    if (s.active && document.body.classList.contains('pet-only')) window.app.toggleUI();
    if (changed) window.dispatchEvent(new Event('resize'));
    $('agenda-panel').hidden = !s.panel || !!s.due;
    $('agenda-alert').hidden = !s.due;
    $('agenda-title').textContent = s.due?.title || '';
    $('agenda-line').textContent = s.line;
    voice.value = s.voice;
    $('speech-controls').hidden = !s.speechId;
    if (stateBeforeSpeech !== s.speechId) playback.select(s.speechId, s.due?.title || '');
    ai.checked = s.aiReminders;
    $('agenda-mode').textContent = s.active
      ? window.i18nManager.t('companion.compact')
      : s.available
        ? window.i18nManager.t('companion.enter')
        : window.i18nManager.t('companion.noMonitor');
    ($('agenda-mode') as HTMLButtonElement).disabled = !s.active && !s.available;
    $('agenda-connect').textContent = s.connected
      ? window.i18nManager.t('companion.reauth')
      : window.i18nManager.t('companion.connect');
    $('agenda-refresh').hidden = $('agenda-disconnect').hidden = !s.connected;
    for (const op of ['connect', 'refresh', 'disconnect'])
      ($('agenda-' + op) as HTMLButtonElement).disabled = s.busy;
    const status = s.busy
      ? window.i18nManager.t('companion.busy')
      : s.error ||
        (s.synced
          ? window.i18nManager.t('companion.lastSync') + new Date(s.synced).toLocaleString(locale())
          : window.i18nManager.t('companion.offline'));
    $('agenda-status').textContent = status;
    $('day-source').textContent = s.connected
      ? 'Google · ' + status
      : window.i18nManager.t('companion.local');
    if (s.panel) list('agenda-list', s.items, true);
    tick();
  });
  setInterval(tick, 15000);
  const translate = () => {
    title.setAttribute('aria-label', window.i18nManager.t('companion.title'));
    time.setAttribute('aria-label', window.i18nManager.t('companion.time'));
    void send('state', locale());
  };
  window.addEventListener('companion-locale', translate);
  translate();

  // Only the hidden UI needs a separate caption window. Mirror the text already
  // shown by the typewriter/streaming dialogue and the active spoken reminder.
  let captionTimer: number | undefined;
  let lastText = '',
    lastTitle = '';
  function refreshCaption() {
    const dialogue = $('dialogue-box');
    const talking = window.audioPlayer?.isPlaying;
    const reminder = state?.due && !talking && (reminderPlaying || Date.now() < reminderUntil);
    const text = reminder
      ? state.line
      : talking || !dialogue.classList.contains('hidden')
        ? ($('dialogue-text').textContent || '').slice(-2048)
        : '';
    const subject = reminder ? state.due?.title || '' : '';
    if (text === lastText && subject === lastTitle) return;
    lastText = text;
    lastTitle = subject;
    $('pet-caption').hidden = !text;
    $('pet-line').textContent = text;
    $('pet-line').scrollTop = $('pet-line').scrollHeight;
    $('pet-subject').textContent = subject;
  }
  new MutationObserver(() => {
    if (document.body.classList.contains('pet-only')) {
      if (captionTimer === undefined) {
        refreshCaption();
        captionTimer = window.setInterval(refreshCaption, 80);
      }
    } else {
      clearInterval(captionTimer);
      captionTimer = undefined;
      lastText = lastTitle = '';
      $('pet-caption').hidden = true;
    }
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}
