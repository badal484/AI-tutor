/** A timer source the controller can be driven by: real timers in production, a manual clock in tests. */
export interface Scheduler {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realScheduler: Scheduler = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

/** Named one-shot timers: setting a name again replaces it. */
export class Timers {
  private readonly handles = new Map<string, { handle: unknown; at: number }>();

  constructor(private readonly s: Scheduler) {}

  set(name: string, ms: number, fn: () => void): void {
    this.clear(name);
    const handle = this.s.setTimeout(() => {
      this.handles.delete(name);
      fn();
    }, ms);
    this.handles.set(name, { handle, at: this.s.now() + ms });
  }

  clear(name: string): void {
    const h = this.handles.get(name);
    if (h) this.s.clearTimeout(h.handle);
    this.handles.delete(name);
  }

  clearAll(): void {
    for (const name of [...this.handles.keys()]) this.clear(name);
  }

  has(name: string): boolean {
    return this.handles.has(name);
  }

  /** Milliseconds until each running timer fires, for the resume snapshot. */
  remaining(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, h] of this.handles) out[name] = Math.max(0, h.at - this.s.now());
    return out;
  }
}

/** A manual scheduler for tests: time moves only when advance() is called. */
export class ManualScheduler implements Scheduler {
  private t: number;
  private seq = 0;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();

  constructor(start = 1_800_000_000_000) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.pending.set(id, { at: this.t + ms, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  /** Moves time forward, firing due timers in order (a timer may set new ones). */
  advance(ms: number): void {
    const target = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const e of this.pending) if (e[1].at <= target && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.pending.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = target;
  }
}
