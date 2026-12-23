export const tones = ['wood', 'chime', 'piano', 'drop', 'bowl', 'digital', 'fadingTriple'] as const;
export type Tone = typeof tones[number];

export function toneOrDefault(value: unknown): Tone {
  return tones.find(tone => tone === value) ?? 'wood';
}

// Three soft beeps per group, repeated at the same pitch with diminishing volume.
function fadingTriple(rate: number) {
  const hz = 880 * 2 ** (1 / 12);
  const mix = new Float64Array(Math.round(2.6 * rate));
  const pulse = new Float64Array(Math.ceil(.23 * rate));
  for (let i = 0; i < pulse.length; i++) {
    const time = i / rate;
    const phase = 2 * Math.PI * hz * time;
    const attack = .5 - .5 * Math.cos(Math.PI * Math.min(1, time / .009));
    const release = .5 - .5 * Math.cos(Math.PI * Math.min(1, (.23 - time) / .045));
    const envelope = .72 * Math.exp(-Math.max(0, time - .064) / .019) + .28 * Math.exp(-time / .055);
    pulse[i] = attack * release * envelope *
      (Math.sin(phase) + .019 * Math.sin(phase * 2) + .004 * Math.sin(phase * 3));
  }
  [.23, .119, .052].forEach((level, group) => {
    [1, .97, .94].forEach((weight, beat) => {
      const start = Math.round(rate * (.06 + group * .8 + beat * .153));
      for (let i = 0; i < pulse.length; i++) mix[start + i] += level * weight * pulse[i];
    });
  });
  // Match the 16-bit PCM reference after overlapping tails have been mixed.
  return Float32Array.from(mix, sample => Math.round(sample * 32767) / 32768);
}

// Each phrase includes its rest, so Web Audio can repeat it without JS timers.
export function synthesize(tone: Tone, rate: number) {
  if (tone === 'fadingTriple') return fadingTriple(rate);
  const length = { wood: 1.1, chime: 2.2, piano: 2.1, drop: 1.4, bowl: 3.2, digital: 1.15 }[tone];
  const samples = new Float32Array(Math.round(rate * length));
  function note(start: number, duration: number, hz: number, level: number, decay: number,
    attack = .003, sweep = 0) {
    const offset = Math.round(start * rate);
    const size = Math.min(samples.length - offset, Math.round(duration * rate));
    for (let i = 0; i < size; i++) {
      const t = i / rate;
      const envelope = (1 - Math.exp(-t / attack)) * Math.exp(-t / decay) * Math.min(1, (size - i) / (rate * .015));
      const phase = hz * t + sweep * .035 * (1 - Math.exp(-t / .035));
      samples[offset + i] += level * envelope * Math.sin(2 * Math.PI * phase);
    }
  }
  switch (tone) {
    case 'wood':
      // Original wooden triple strike from hhhynnn/pomodoro-timer.
      for (const start of [0, .22, .44]) {
        note(start, .26, 540, .38, .055, .0015);
        note(start, .26, 810, .171, .038, .0015);
        note(start, .26, 1490, .114, .018, .0015);
      }
      break;
    case 'chime':
      [880, 1318.51, 1108.73].forEach((hz, i) => {
        note(i * .24, 1.5, hz, .19, .37);
        note(i * .24, .7, hz * 2.76, .045, .14);
      });
      break;
    case 'piano':
      [329.63, 392, 523.25].forEach((hz, i) => {
        note(i * .23, 1.45, hz, .29, .38, .005);
        note(i * .23, 1, hz * 2.002, .105, .21);
        note(i * .23, .55, hz * 3.006, .047, .13);
      });
      break;
    case 'drop':
      note(0, .45, 970, .31, .08, .004, -520);
      note(.26, .52, 1290, .25, .1, .004, -640);
      break;
    case 'bowl':
      note(0, 3, 349.23, .24, 1.1, .017);
      note(0, 3, 350.1, .17, 1.2, .017);
      note(0, 2.4, 940.5, .09, .71);
      note(0, 1.7, 1701, .045, .35);
      break;
    case 'digital':
      for (const start of [0, .18, .48, .66]) note(start, .105, 1046.5, .21, 1, .004);
  }
  return samples;
}

export class Alarm {
  private context?: AudioContext;
  private playing?: AudioBufferSourceNode;
  private cache = new Map<Tone, AudioBuffer>();
  private revision = 0;

  async unlock() {
    try {
      this.context ??= new AudioContext();
      if (this.context.state === 'suspended') await this.context.resume();
    } catch { /* Visual completion still works when Web Audio is unavailable. */ }
  }

  async play(tone: Tone, volume: number, duration?: number) {
    this.stop();
    if (volume <= 0 || duration === 0) return;
    const revision = this.revision;
    await this.unlock();
    const audio = this.context;
    if (revision !== this.revision || !audio || audio.state !== 'running') return;
    let buffer = this.cache.get(tone);
    if (!buffer) {
      const samples = synthesize(tone, audio.sampleRate);
      buffer = audio.createBuffer(1, samples.length, audio.sampleRate);
      buffer.getChannelData(0).set(samples);
      this.cache.set(tone, buffer);
    }
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = buffer;
    source.loop = duration !== undefined;
    source.connect(gain);
    gain.connect(audio.destination);
    gain.gain.value = volume / 5;
    source.onended = () => {
      if (this.playing === source) this.playing = undefined;
      source.disconnect();
      gain.disconnect();
    };
    this.playing = source;
    const start = audio.currentTime;
    source.start(start);
    if (duration !== undefined) {
      gain.gain.setValueAtTime(volume / 5, start + duration - .02);
      gain.gain.linearRampToValueAtTime(0, start + duration);
      source.stop(start + duration);
    }
  }

  stop() {
    this.revision++;
    this.playing?.stop();
    this.playing = undefined;
  }

  dispose() {
    this.stop();
    this.cache.clear();
    void this.context?.close();
  }
}
