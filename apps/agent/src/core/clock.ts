/**
 * Billable time for one agent's run: wall time minus the time the learner was disconnected (HLD:
 * "billable seconds = wall time minus reconnecting time"), on top of what earlier agents for the same
 * session already billed. Heartbeats send the cumulative total; the API only moves it forward.
 */
export class BillableClock {
  private startedAt: number | null = null;
  private pausedAt: number | null = null;
  private pausedMs = 0;

  constructor(
    private readonly carriedS: number,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    if (this.startedAt === null) this.startedAt = this.now();
  }

  get paused(): boolean {
    return this.pausedAt !== null;
  }

  pause(): void {
    if (this.startedAt !== null && this.pausedAt === null) this.pausedAt = this.now();
  }

  resume(): void {
    if (this.pausedAt !== null) {
      this.pausedMs += this.now() - this.pausedAt;
      this.pausedAt = null;
    }
  }

  /** Seconds billable so far in this session, including what earlier agents billed. */
  billableS(): number {
    if (this.startedAt === null) return this.carriedS;
    const end = this.pausedAt ?? this.now();
    return this.carriedS + Math.max(0, (end - this.startedAt - this.pausedMs) / 1000);
  }
}
