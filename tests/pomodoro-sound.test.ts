import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Alarm, synthesize, tones } from '../src/pomodoro/sound.ts';
import { preferences } from '../src/pomodoro/timer.ts';

test('each alarm has its own audible non-clipping waveform with silent endpoints', () => {
  const signatures = new Set<string>();
  for (const tone of tones) {
    const samples = synthesize(tone, 48000);
    const peak = samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
    assert.ok(peak > .1 && peak < 1, tone);
    assert.equal(samples[0], 0);
    assert.equal(samples.at(-1), 0);
    signatures.add(samples.slice(100, 110).join());
  }
  assert.equal(signatures.size, tones.length);
});

test('fading triples keep their pitch and fade across three groups at both sample rates', () => {
  for (const rate of [44100, 48000]) {
    const samples = synthesize('fadingTriple', rate);
    assert.equal(samples.length, Math.round(2.6 * rate));
    const levels = [1, .119 / .23, .052 / .23];
    // The tail of each beep overlaps the next. Compare the mixed peaks to the reference.
    const peaks = [.21954, .20996, .20392];
    for (const [group, level] of levels.entries()) {
      for (const [beat, reference] of peaks.entries()) {
        const start = Math.round(rate * (.06 + group * .8 + beat * .153));
        const segment = samples.slice(start, start + Math.round(rate * .1));
        const peak = Math.max(...segment);
        assert.ok(Math.abs(peak - level * reference) < .001);
        const crossings: number[] = [];
        for (let i = 1; i < segment.length; i++) {
          if (segment[i - 1] <= 0 && segment[i] > 0) crossings.push(i);
        }
        const hz = 70 * rate / (crossings[80] - crossings[10]);
        assert.ok(Math.abs(hz - 932.33) < .5);
      }
    }
    assert.ok(samples.slice(Math.round(2.2 * rate)).every(x => x === 0));
  }
});

test('saved alarm choices and a hidden record panel survive reload', () => {
  for (const tone of tones) {
    const p = preferences({ tone, volume: 0, ringDuration: 12, showRecords: false });
    assert.equal(p.tone, tone);
    assert.equal(p.volume, 0);
    assert.equal(p.ringDuration, 12);
    assert.equal(p.showRecords, false);
  }
  assert.equal(preferences().tone, 'wood');
});

test('switching previews interrupts the last sound and confirm cancels pending playback', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const events: string[] = [];
  class PreviewAudio {
    state = 'running';
    sampleRate = 8000;
    currentTime = 0;
    createBuffer(_channels: number, size: number) {
      return { getChannelData: () => new Float32Array(size) };
    }
    createBufferSource() {
      return {
        loop: true,
        connect() {},
        start() { events.push(this.loop ? 'loop' : 'play'); },
        stop() { events.push('stop'); }
      };
    }
    createGain() { return { gain: { value: 0 }, connect() {} }; }
    close() { events.push('close'); }
  }
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: PreviewAudio });
  const preview = new Alarm();
  try {
    await preview.play('wood', 3);
    await preview.play('piano', 3);
    await preview.play('piano', 3);
    await preview.play('drop', 0);
    assert.deepEqual(events, ['play', 'stop', 'play', 'stop', 'play', 'stop']);
    const rapid = [preview.play('digital', 3), preview.play('chime', 3), preview.play('bowl', 3)];
    await Promise.all(rapid);
    assert.deepEqual(events.slice(6), ['play']);
    const pending = preview.play('drop', 3);
    preview.stop();
    await pending;
    assert.deepEqual(events.slice(6), ['play', 'stop']);
  } finally {
    preview.dispose();
    if (original) Object.defineProperty(globalThis, 'AudioContext', original);
    else Reflect.deleteProperty(globalThis, 'AudioContext');
  }
});
