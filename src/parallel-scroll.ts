import { clamp } from './time.ts';

export const overscan = 3;

// Velocities are in CSS px/ms. Store the curve in days so rebasing the buffered
// columns during a long swipe does not change its remaining distance.
const deceleration = .014;
const filterMs = 18;

// Start gently, then track the hand one-to-one across intermediate dates.
function gestureDistance(travel: number, width: number) {
  const ramp = width / 2;
  return travel < ramp ? travel * travel / (2 * ramp) : travel - ramp / 2;
}

function projectedEdge(offset: number, width: number, speed: number, lookahead: number) {
  const velocity = speed / width;
  // Limit the forecast until we have seen sustained input. A single wheel
  // notch should cover its own distance, not launch a multi-day fling.
  const projection = velocity * Math.min(lookahead, Math.abs(speed) / (2 * deceleration));
  const projected = offset + clamp(projection, -overscan, overscan);
  // Pick the closest edge to the forecast, even if it is just behind us.
  const direction = Math.sign(speed || projected);
  return direction * Math.floor(direction * projected + .5);
}

function stoppingPlan(distance: number, velocity: number, width: number) {
  // Solve d = vT/2. On very slow pulls, coast at the same speed for the
  // excess distance instead of speeding up or stretching the braking phase.
  const stopTime = velocity ? 2 * distance / velocity : 0;
  // When there is too little room to brake, blend out the incoming velocity
  // while the correction is already underway. No delay or second snap.
  const turn = velocity ? clamp(16 / Math.abs(velocity * width), 24, 48) : 0;
  const braking = stopTime >= turn ? Math.min(420, stopTime) : 0;
  const duration = braking ? distance / velocity + braking / 2 : 210 + Math.abs(distance) * 380;
  return { distance, velocity, braking, duration, turn };
}

type Plan = ReturnType<typeof stoppingPlan>;

function displacement(plan: Plan, elapsed: number) {
  if (plan.braking) {
    const remaining = plan.duration - elapsed;
    if (remaining >= plan.braking) return plan.velocity * elapsed;
    return plan.distance - plan.velocity * remaining ** 2 / (2 * plan.braking);
  }
  const t = clamp(elapsed / plan.duration, 0, 1);
  const advance = Math.min(elapsed, plan.turn);
  const drift = plan.turn ? plan.velocity * advance * (1 - advance / (2 * plan.turn)) : 0;
  // The correction adds neither velocity nor acceleration at either end.
  const blend = t ** 3 * (10 - 15 * t + 6 * t ** 2);
  return drift + (plan.distance - drift) * blend;
}

interface WheelInput {
  at: number;
  started: number;
  frameAt?: number;
  sampleAt?: number;
  pending: number;
  speed: number;
  travel: number;
  tail?: number;
  remainder?: number;
}

// Keep the headers, spans and timed columns on one fractional day offset.
export class DayScroll {
  private frame?: number;
  private target?: number;
  private offset = 0;
  private drag?: { id: number; x: number };
  private pointer?: { at: number; speed: number; plan: Plan };
  private input?: WheelInput;
  private coast?: { plan: Plan; start: number; travelled: number };

  private win: Window;
  private motion: MediaQueryList;
  private width: () => number;
  private shift: (days: number) => void;
  private translate: (days: number) => void;
  private settled: () => void;

  constructor(win: Window, width: () => number, shift: (days: number) => void,
    translate: (days: number) => void, settled: () => void) {
    this.win = win;
    this.motion = win.matchMedia('(prefers-reduced-motion: reduce)');
    this.width = width;
    this.shift = shift;
    this.translate = translate;
    this.settled = settled;
  }

  get position() { return this.offset; }

  get moving() { return !!this.drag || !!this.offset || this.frame !== undefined; }

  private stop() {
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.frame = this.target = this.input = this.coast = this.pointer = undefined;
  }

  reset() {
    this.stop();
    this.drag = undefined;
    this.offset = 0;
    this.translate(0);
  }

  private move(amount: number) {
    this.offset += amount;
    // Use the whole pre-rendered strip. A glide to its last edge should not
    // rebuild the calendar a day before it stops.
    if (Math.abs(this.offset) >= overscan) {
      const days = Math.trunc(this.offset);
      this.offset -= days;
      this.shift(days);
    }
    this.translate(this.offset);
  }

  private glide(to: number) {
    this.stop();
    const start = this.offset, time = this.win.performance.now();
    this.target = to;
    const duration = this.motion.matches ? 0 : 190;
    const tick = (now: number) => {
      const part = duration ? clamp((now - time) / duration, 0, 1) : 1;
      if (part < 1) {
        this.offset = to + (start - to) * (1 - part) ** 3;
        this.translate(this.offset);
        this.frame = this.win.requestAnimationFrame(tick);
      } else {
        this.reset();
        if (to) this.shift(to);
        this.settled();
      }
    };
    this.frame = this.win.requestAnimationFrame(tick);
  }

  // Translate the buffered columns while rebasing the rendered dates along the way.
  travel(days: number) {
    this.stop();
    this.drag = undefined;
    const distance = days - this.offset;
    const start = this.win.performance.now();
    const duration = this.motion.matches ? 0 :
      Math.min(800, 300 + Math.abs(distance) * 22);
    let progress = 0;
    const tick = (now: number) => {
      const elapsed = duration ? clamp((now - start) / duration, 0, 1) : 1;
      const next = 1 - (1 - elapsed) ** 3;
      this.move((next - progress) * distance);
      progress = next;
      if (elapsed < 1) this.frame = this.win.requestAnimationFrame(tick);
      else {
        const rest = Math.round(this.offset);
        this.reset();
        if (rest) this.shift(rest);
        this.settled();
      }
    };
    this.frame = this.win.requestAnimationFrame(tick);
  }

  step(amount: number) {
    if (this.drag) return;
    const target = (this.target ?? Math.round(this.offset)) + amount;
    if (Math.abs(target) > overscan) {
      this.shift(Math.sign(target));
      this.offset = clamp(this.offset - Math.sign(target), -overscan, overscan);
      this.glide(target - Math.sign(target));
    } else this.glide(target);
  }

  private schedule() {
    this.frame ??= this.win.requestAnimationFrame(this.tick);
  }

  // Follow the hand while it drives the scroll. Keep a complete trajectory
  // ready after every frame, including the very first one.
  private drive(input: WheelInput, now: number) {
    const dx = input.pending;
    input.pending = 0;
    const dt = input.sampleAt === undefined ? 1000 / 60 : clamp(now - input.sampleAt, 4, 64);
    const frameMs = input.frameAt === undefined ? dt : clamp(now - input.frameAt, 0, dt);
    input.sampleAt = now;
    const rate = Math.abs(dx / dt);
    const width = this.width();
    const coast = this.coast;
    let previous = input.speed;

    // A trackpad continues sending ever smaller wheel events after release.
    // They belong to the existing coast, even if they outlast its last frame.
    if (input.tail !== undefined || (coast && rate < Math.abs(previous) * .94)) {
      const limit = input.tail ?? Math.abs(previous);
      if (rate <= Math.max(.4, limit * 1.65) || (!coast && Math.abs(dx) < 8)) {
        input.tail = Math.min(limit, rate);
        return;
      }
      // A deliberate second push takes over from the current speed, never
      // from the peak of the previous gesture.
      const elapsed = coast ? (input.frameAt ?? now) - coast.start : 0;
      previous = coast?.plan.braking
        ? coast.plan.velocity * width * clamp((coast.plan.duration - elapsed) / coast.plan.braking, 0, 1) : 0;
      if (!coast) input.travel = 0;
      input.started = now;
    }
    // Ease into the gesture once. Do not bank deltas at every column edge:
    // accumulated input must not launch another day after a near miss.
    const start = input.travel;
    input.travel += Math.abs(dx);
    if (input.travel < 5 && !coast && !this.offset) return;
    const eased = Math.sign(dx) * (gestureDistance(input.travel, width) - gestureDistance(start, width));
    const speed = (previous * filterMs + eased) / (filterMs + dt);
    input.tail = undefined;
    input.speed = speed;
    const delta = speed * frameMs / width;
    const intended = this.offset + delta;
    const lookahead = filterMs + clamp(now - input.started, 0, 120);
    const forecast = projectedEdge(intended, width, speed, lookahead);
    // Count the initial take-up only when deciding whether to leave the
    // starting day. Never add it to the forecast for subsequent days.
    const firstDay = input.travel >= width / 2 && input.travel < width && intended * speed > 0;
    const edge = !forecast && firstDay ? Math.sign(speed) : forecast;
    this.move(delta);
    this.coast = { plan: stoppingPlan(edge - intended, speed / width, width), start: now, travelled: 0 };
  }

  private tick = (now: number) => {
    this.frame = undefined;
    const input = this.input;
    if (input) {
      if (input.pending) this.drive(input, now);
      input.frameAt = now;
    }
    const coast = this.coast;
    if (!coast) return;
    const { plan, start, travelled } = coast;
    const elapsed = now - start;
    if ((plan.distance || plan.turn) && elapsed < plan.duration && !this.motion.matches) {
      const next = displacement(plan, elapsed);
      if (next !== travelled) this.move(next - travelled);
      coast.travelled = next;
      this.schedule();
      return;
    }
    // Commit the exact edge in this frame, without a second snap animation.
    const rest = Math.round(this.offset + plan.distance - travelled);
    this.coast = undefined;
    if (input) input.tail ??= Math.abs(input.speed);
    this.offset = 0;
    if (rest) this.shift(rest);
    this.translate(0);
    this.settled();
  };

  snap() {
    const now = this.win.performance.now();
    const sample = this.pointer;
    this.stop();
    if (!this.offset && !sample) return;
    const plan = sample && now - sample.at < 65 ? sample.plan :
      stoppingPlan(Math.round(this.offset) - this.offset, 0, this.width());
    this.coast = { plan, start: now, travelled: 0 };
    this.schedule();
  }

  pan(dx: number) {
    if (!dx) return;
    const previous = this.pointer;
    this.stop();
    const at = this.win.performance.now();
    const dt = previous ? Math.max(1, at - previous.at) : 16;
    // The final hand movement bounds the release speed, even when earlier
    // samples were much faster.
    const continuing = previous && dt < 65 && dx * previous.speed > 0;
    const speed = continuing
      ? Math.sign(dx) * Math.min(Math.abs(dx / dt), Math.abs(previous.speed * filterMs + dx) / (filterMs + dt))
      : dx / (filterMs + 16);
    const width = this.width();
    const proposed = this.offset + dx / width;
    const edge = projectedEdge(proposed, width, speed, continuing ? 100 : 0);
    this.move(dx / width);
    this.pointer = { at, speed, plan: stoppingPlan(edge - proposed, continuing ? speed / width : 0, width) };
  }

  wheel(event: WheelEvent) {
    if (event.ctrlKey || event.metaKey || this.drag) return;
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (!horizontal && !event.shiftKey) return;
    event.preventDefault();
    const scale = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? this.width() : 1;
    const dx = (horizontal ? event.deltaX : event.deltaY) * scale;
    if (!dx) return;
    const at = this.win.performance.now();
    const reversing = this.input && dx * (this.input.pending || this.input.speed) < 0;
    const expired = !this.input || at - this.input.at > 85;
    if ((reversing || expired) && Math.abs(dx) < 5 && (this.coast || this.input?.tail !== undefined && !expired)) return;
    if (!this.input || expired || reversing) {
      this.stop();
      this.input = { at, started: at, pending: 0, speed: 0, travel: 0 };
    }
    this.input.at = at;
    if (this.motion.matches) {
      const total = (this.input.remainder ?? this.offset) + dx / this.width();
      const whole = Math.round(total);
      this.input.remainder = total - whole;
      this.offset = 0;
      if (whole) {
        this.shift(whole);
        this.translate(0);
        this.settled();
      }
      return;
    }
    this.input.pending += dx;
    this.schedule();
  }

  bindHeader(head: HTMLElement) {
    head.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      this.stop();
      this.drag = { id: event.pointerId, x: event.clientX };
      head.setPointerCapture(event.pointerId);
    });
    head.addEventListener('pointermove', event => {
      if (event.pointerId !== this.drag?.id) return;
      this.pan(this.drag.x - event.clientX);
      this.drag.x = event.clientX;
    });
    const release = (event: PointerEvent) => {
      if (event.pointerId !== this.drag?.id) return;
      this.drag = undefined;
      this.snap();
    };
    head.addEventListener('pointerup', release);
    head.addEventListener('pointercancel', release);
    head.addEventListener('lostpointercapture', release);
  }
}
