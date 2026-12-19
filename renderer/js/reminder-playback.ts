// Decode 16-bit PCM directly, including extended WAV headers.
function decodeWave(ctx: AudioContext, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let channels = 0,
    rate = 0;
  for (let p = 12; p + 8 <= bytes.length; ) {
    const size = view.getUint32(p + 4, true);
    const tag = view.getUint32(p);
    p += 8;
    if (size > bytes.length - p) break;
    if (
      tag === 0x666d7420 &&
      size >= 16 &&
      view.getUint16(p, true) === 1 &&
      view.getUint16(p + 14, true) === 16
    ) {
      channels = view.getUint16(p + 2, true);
      rate = view.getUint32(p + 4, true);
    }
    if (tag === 0x64617461 && channels > 0 && channels <= 2 && rate) {
      const frames = Math.floor(size / (2 * channels));
      const buffer = ctx.createBuffer(channels, frames, rate);
      for (let c = 0; c < channels; c++) {
        const output = buffer.getChannelData(c);
        for (let i = 0; i < frames; i++)
          output[i] = view.getInt16(p + 2 * (i * channels + c), true) / 32768;
      }
      return buffer;
    }
    p += size + (size % 2);
  }
  throw Error('Unsupported WAV');
}

// One short utterance per visible reminder. Chat retains priority over the audio device.
export class ReminderPlayback {
  private source?: AudioBufferSourceNode | MediaElementAudioSourceNode;
  private frame = 0;
  private reset?: () => void;
  private id = '';
  private title = '';
  constructor(private status: (message: string) => void) {}

  select(id: string, title: string) {
    if (this.id === id) return;
    this.stop();
    this.id = id;
    this.title = title;
    this.status(id ? 'preparing' : '');
  }

  stop() {
    this.id = '';
    cancelAnimationFrame(this.frame);
    if (this.source) {
      if (this.source instanceof MediaElementAudioSourceNode) {
        const audio = this.source.mediaElement;
        audio.onended = audio.onerror = null;
        audio.pause();
        URL.revokeObjectURL(audio.src);
      } else {
        this.source.onended = null;
        this.source.stop();
      }
      this.source.disconnect();
      this.source = undefined;
      if (!window.audioPlayer?.isPlaying) window.live2dManager?.stopLipSync();
    }
    this.reset?.();
    this.reset = undefined;
    this.status('');
  }

  private gesture() {
    const pet = window.live2dManager;
    const info = pet?.extractModelInfo();
    if (!info) return;
    const sleepy = /睡觉|就寝|晚安|bedtime|sleep/i.test(this.title);
    const lively = /喝水|活动|休息|运动|water|break|exercise/i.test(this.title);
    const motion = info.mappedMotions?.find((m) => m.alias === (lively ? 'sway' : 'nod'));
    const expression = info.mappedExpressions?.find((e) => e.alias === (sleepy ? 'sleepy' : 'happy'));
    const normal = info.mappedExpressions?.find((e) => e.alias === 'normal');
    const prior = pet.currentExpression || normal?.id;
    const model = pet.model;
    if (motion) pet.playMotion(motion.group, motion.index);
    if (expression && prior) {
      pet.setExpression(expression.id);
      this.reset = () => {
        if (pet.model === model && pet.currentExpression === expression.id) pet.setExpression(prior);
      };
    }
  }

  async play(id: string, bytes: Uint8Array | null) {
    if (!id || this.id !== id) return;
    try {
      const player = window.audioPlayer;
      const ctx = player?.audioContext;
      if (!ctx || !bytes?.length) throw Error();
      await ctx.resume();
      if (this.id !== id) return;
      if (player.isPlaying) {
        this.status('chatBusy');
        return;
      }
      const wav = bytes[0] === 82 && bytes[1] === 73 ? decodeWave(ctx, bytes) : null;
      const source = wav ? ctx.createBufferSource() : ctx.createMediaElementSource(new Audio());
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      const samples = new Float32Array(analyser.fftSize);
      const gain = ctx.createGain();
      gain.gain.value = player.volume;
      source.connect(analyser).connect(gain).connect(ctx.destination);
      this.source = source;
      const ended = () => {
        if (this.source === source) this.stop();
      };
      if (source instanceof MediaElementAudioSourceNode) {
        const audio = source.mediaElement;
        audio.onended = ended;
        audio.onerror = () => {
          if (this.source === source) {
            this.stop();
            this.status('audioError');
          }
        };
        audio.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'audio/mpeg' }));
        await audio.play();
        if (this.source !== source) return;
      } else {
        source.buffer = wav;
        source.onended = ended;
        source.start();
      }
      this.status('playing');
      const animate = () => {
        if (player.isPlaying) {
          this.stop();
          return;
        }
        analyser.getFloatTimeDomainData(samples);
        let power = 0;
        for (const sample of samples) power += sample * sample;
        const rms = Math.sqrt(power / samples.length);
        window.live2dManager?.setLipSync(Math.min(1, Math.max(0, (rms - 0.009) * 8)));
        this.frame = requestAnimationFrame(animate);
      };
      animate();
      this.gesture();
    } catch {
      if (this.id !== id) return;
      this.stop();
      this.status('voiceError');
    }
  }
}
