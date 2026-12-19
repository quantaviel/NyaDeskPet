import type { AgentHandler } from './agent/handler';
export type VoiceMode = 'off' | 'provider';
const SPEECH_TIMEOUT_MS = 20000;

export class Announcement {
  private active?: { id: string; abort: AbortController };
  constructor(
    private agent: AgentHandler,
    private deliver: (id: string, audio: Buffer | null) => void
  ) {}
  async update(id: string, mode: VoiceMode, words: Promise<string>) {
    if (this.active?.id === id) return;
    this.active?.abort.abort();
    this.active = undefined;
    if (!id || mode === 'off') return;
    const abort = new AbortController();
    this.active = { id, abort };
    const text = await words;
    if (abort.signal.aborted) return;
    const timeout = setTimeout(() => {
      if (!abort.signal.aborted) {
        abort.abort();
        this.deliver(id, null);
      }
    }, SPEECH_TIMEOUT_MS);
    abort.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
    try {
      const tts = this.agent.getPrimaryTTSProvider();
      if (!tts) throw Error('TTS unavailable');
      const { audio } = await tts.synthesize({ text, format: 'mp3' });
      if (!abort.signal.aborted) this.deliver(id, audio);
    } catch {
      if (!abort.signal.aborted) this.deliver(id, null);
    } finally {
      clearTimeout(timeout);
    }
  }
}
