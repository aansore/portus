export interface VelocitySample {
  pos: number;
  timeMs: number;
}

export class VelocityTracker {
  private samples: VelocitySample[] = [];
  private readonly maxAgeMs: number;
  private readonly maxVelocity: number;

  constructor(maxAgeMs = 100, maxVelocity = 3.8) {
    this.maxAgeMs = maxAgeMs;
    this.maxVelocity = maxVelocity;
  }

  addSample(pos: number, timeMs: number): void {
    this.samples.push({ pos, timeMs });
    this.prune(timeMs);
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.maxAgeMs;
    while (this.samples.length > 2 && this.samples[0].timeMs < cutoff) {
      this.samples.shift();
    }
  }

  computeVelocity(): number {
    if (this.samples.length < 2) return 0;
    const last = this.samples[this.samples.length - 1];
    this.prune(last.timeMs);
    if (this.samples.length < 2) return 0;
    const first = this.samples[0];
    const dt = last.timeMs - first.timeMs;
    if (dt <= 0) return 0;
    const raw = (last.pos - first.pos) / dt;
    if (!Number.isFinite(raw)) return 0;
    return Math.max(-this.maxVelocity, Math.min(this.maxVelocity, raw));
  }

  reset(): void {
    this.samples = [];
  }
}

export function stepMomentum(
  velocityPxPerMs: number,
  dtMs: number,
  timeConstantMs = 250,
  minVelocity = 0.04
): { deltaPx: number; nextVelocity: number; done: boolean } {
  if (
    !Number.isFinite(velocityPxPerMs) ||
    !Number.isFinite(dtMs) ||
    dtMs <= 0 ||
    Math.abs(velocityPxPerMs) < minVelocity
  ) {
    return { deltaPx: 0, nextVelocity: 0, done: true };
  }
  const safeDt = Math.min(dtMs, 64);
  const decay = Math.exp(-safeDt / Math.max(1, timeConstantMs));
  const nextVelocity = velocityPxPerMs * decay;
  // Integrate exponential velocity over [0, safeDt]
  const deltaPx = velocityPxPerMs * timeConstantMs * (1 - decay);
  const done = Math.abs(nextVelocity) < minVelocity;
  return {
    deltaPx,
    nextVelocity: done ? 0 : nextVelocity,
    done,
  };
}

export interface MomentumScrollerOptions {
  getScroll: () => number;
  setScroll: (next: number) => void;
  getMaxScroll: () => number;
  onFrame?: () => void;
  timeConstantMs?: number;
  minVelocity?: number;
}

export interface MomentumScroller {
  start: (initialVelocity: number) => void;
  stop: () => void;
  isRunning: () => boolean;
}

export function createMomentumScroller(
  options: MomentumScrollerOptions
): MomentumScroller {
  const timeConstantMs = options.timeConstantMs ?? 250;
  const minVelocity = options.minVelocity ?? 0.04;
  let rafId: number | null = null;
  let velocity = 0;
  let lastTime = 0;
  let virtualScroll = 0;

  const stop = () => {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    velocity = 0;
  };

  const tick = (now: number) => {
    if (rafId === null) return;
    const dt = lastTime > 0 ? now - lastTime : 16;
    lastTime = now;

    const maxScroll = Math.max(0, options.getMaxScroll());
    const step = stepMomentum(velocity, dt, timeConstantMs, minVelocity);
    if (step.done) {
      stop();
      return;
    }

    virtualScroll += step.deltaPx;
    const clamped = Math.max(0, Math.min(maxScroll, virtualScroll));
    options.setScroll(clamped);
    options.onFrame?.();

    const hitStart = clamped <= 0 && step.deltaPx < 0;
    const hitEnd = clamped >= maxScroll && step.deltaPx > 0;
    if (hitStart || hitEnd) {
      stop();
      return;
    }

    virtualScroll = clamped;
    velocity = step.nextVelocity;
    rafId = requestAnimationFrame(tick);
  };

  const start = (initialVelocity: number) => {
    stop();
    if (typeof requestAnimationFrame !== "function") return;
    if (
      !Number.isFinite(initialVelocity) ||
      Math.abs(initialVelocity) < minVelocity
    ) {
      return;
    }
    const maxScroll = Math.max(0, options.getMaxScroll());
    if (maxScroll <= 0) return;
    velocity = initialVelocity;
    virtualScroll = options.getScroll();
    lastTime = typeof performance !== "undefined" ? performance.now() : Date.now();
    rafId = requestAnimationFrame(tick);
  };

  return {
    start,
    stop,
    isRunning: () => rafId !== null,
  };
}

export function shouldApplyTerminalScrollInertia(params: {
  isAlternateBuffer: boolean;
  hasSelectionHandles: boolean;
  isPinching: boolean;
  isLongPressActive: boolean;
}): boolean {
  return (
    !params.isAlternateBuffer &&
    !params.hasSelectionHandles &&
    !params.isPinching &&
    !params.isLongPressActive
  );
}
