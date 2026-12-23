import { FocusLog } from './records.ts';
import { toneOrDefault, type Tone } from './sound.ts';

// Adapted from hhhynnn/pomodoro-timer, index.html at 92788cf.
export const modes = ['focusTime', 'shortBreak', 'longBreak'] as const;
export type Mode = typeof modes[number];
export const defaults = { focusTime: 1500, shortBreak: 300, longBreak: 900 };

export function bounded(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export interface Preferences {
  tone: Tone;
  volume: number;
  ringDuration: number;
  showRecords: boolean;
}

export function preferences(saved?: Partial<Preferences>): Preferences {
  return {
    tone: toneOrDefault(saved?.tone),
    volume: bounded(saved?.volume, 0, 5, 3),
    ringDuration: bounded(saved?.ringDuration, 0, 60, 60),
    showRecords: saved?.showRecords !== false
  };
}

export class Timer {
  durations = { ...defaults };
  mode: Mode;
  status: 'idle' | 'running' | 'paused';
  remainingMs: number;
  totalMs: number;
  log: FocusLog;
  deadline: number | null = null;
  checkpoint: number | null = null;
  roundCompleted: boolean;

  constructor(saved: Partial<Timer> = {}) {
    for (const mode of modes) {
      this.durations[mode] = Math.round(bounded(saved.durations?.[mode], 1, 7200, defaults[mode]));
    }
    this.mode = saved.mode && modes.includes(saved.mode) ? saved.mode : 'focusTime';
    this.status = saved.status === 'running' || saved.status === 'paused' ? saved.status : 'idle';
    this.remainingMs = bounded(saved.remainingMs, -1e15, 7200000, this.durations[this.mode] * 1000);
    this.totalMs = bounded(saved.totalMs, Math.max(0, this.remainingMs), 1e15, Math.max(0, this.remainingMs));
    this.log = new FocusLog(saved.log);
    this.roundCompleted = saved.roundCompleted === true;
    if (this.status === 'idle') this.reset();
    if (this.status === 'running') {
      if (Number.isSafeInteger(saved.deadline) && Number.isSafeInteger(saved.checkpoint) && saved.checkpoint! >= 0 && saved.checkpoint! < 8.64e15) {
        this.deadline = saved.deadline!;
        this.checkpoint = saved.checkpoint!;
      } else this.status = 'paused';
    }
  }

  get expired() { return this.status !== 'idle' && this.remainingMs <= 0; }
  nextMode(count: number): Mode {
    if (this.mode !== 'focusTime') return 'focusTime';
    return count > 0 && count % 4 === 0 ? 'longBreak' : 'shortBreak';
  }

  // A stored deadline survives throttling, closed views, and plugin restarts.
  tick(now = Date.now()) {
    if (this.status !== 'running' || this.deadline === null || this.checkpoint === null) return false;
    const until = Math.max(now, this.checkpoint);
    const due = !this.roundCompleted && until >= this.deadline;
    if (this.mode === 'focusTime') {
      // Record the exact deadline even if the app slept through midnight.
      const split = due ? Math.max(this.deadline, this.checkpoint) : until;
      this.log.advance(this.checkpoint, split, this.deadline);
      if (due) this.log.complete(split);
      this.log.advance(split, until, this.deadline);
    }
    this.checkpoint = until;
    this.remainingMs = this.deadline - until;
    if (due) this.roundCompleted = true;
    return due;
  }

  private completeIfDue(now: number) {
    if (!this.expired || this.roundCompleted) return false;
    this.roundCompleted = true;
    if (this.mode === 'focusTime') this.log.complete(now);
    return true;
  }

  display() {
    const seconds = Math.ceil(this.remainingMs / 1000);
    return {
      minutes: Math.floor(Math.abs(seconds) / 60),
      seconds: Math.abs(seconds) % 60,
      negative: seconds < 0
    };
  }

  toggle(now = Date.now()) {
    this.tick(now);
    if (this.expired) return this.reset(now);
    if (this.status === 'running') {
      this.status = 'paused';
      this.deadline = this.checkpoint = null;
    } else {
      this.status = 'running';
      this.deadline = now + this.remainingMs;
      this.checkpoint = now;
    }
  }

  restoreDurations() {
    this.durations = { ...defaults };
    // Active rounds keep their deadline, elapsed work and original progress scale.
    if (this.status === 'idle') this.remainingMs = this.totalMs = this.durations[this.mode] * 1000;
  }

  reset(now = Date.now()) {
    this.tick(now);
    this.log.end();
    this.status = 'idle';
    this.remainingMs = this.totalMs = this.durations[this.mode] * 1000;
    this.deadline = this.checkpoint = null;
    this.roundCompleted = false;
  }

  switchMode(mode: Mode, now = Date.now()) {
    this.reset(now);
    this.mode = mode;
    this.remainingMs = this.totalMs = this.durations[mode] * 1000;
  }

  setSeconds(seconds: number, now = Date.now()) {
    if (!Number.isFinite(seconds)) return false;
    const completed = this.tick(now);
    const next = Math.max(this.status === 'idle' ? 1 : -1e12, Math.min(7200, Math.round(seconds))) * 1000;
    if (this.status === 'idle') {
      this.durations[this.mode] = next / 1000;
      this.totalMs = next;
    } else {
      this.totalMs = Math.max(0, next, this.totalMs + next - this.remainingMs);
    }
    this.remainingMs = next;
    if (this.status === 'running') {
      this.deadline = now + next;
      this.checkpoint = now;
    }
    return this.completeIfDue(now) || completed;
  }

  adjust(seconds: number, now = Date.now()) {
    const completed = this.tick(now);
    return this.setSeconds(Math.ceil(this.remainingMs / 1000) + seconds, now) || completed;
  }
}
