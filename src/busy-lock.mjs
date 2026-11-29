// One-at-a-time execution lock shared by every agent that talks to the 1Act daemon.
//
// Several agents may drive 1Act at once (e.g. two sub-agents in different threads). Native input,
// the preview HUD and the Chrome bridge are single shared resources, so calls run one at a time,
// but nobody should wait silently: a queued caller is told who holds 1Act, for how long, and its
// position. A caller that gives up (timeout or closed connection) is dropped from the queue and its
// code never runs later.

export class BusyError extends Error {
  constructor(message, info) {
    super(message);
    this.name = "BusyError";
    this.busy = info;
  }
}

export class BusyLock {
  constructor() {
    this.active = null;
    this.waiting = [];
    this._tail = Promise.resolve();
  }

  status(now = Date.now()) {
    const view = (e) => e && { session: e.session, label: e.label, sinceMs: now - (e.startedAt ?? e.enqueuedAt) };
    return { busy: Boolean(this.active), active: view(this.active), waiting: this.waiting.map(view) };
  }

  /**
   * Waits for the lock. Returns a release function.
   * @param {{session?: string, label?: string}} meta
   * @param {{queueTimeoutMs?: number, onQueued?: Function, gone?: Promise<void>}} options
   */
  async acquire(meta, { queueTimeoutMs = 180_000, onQueued, gone } = {}) {
    const entry = { ...meta, enqueuedAt: Date.now() };
    const turn = this._tail;
    let release;
    const mine = new Promise((resolve) => (release = resolve));
    this._tail = turn.then(() => mine);

    if (this.active || this.waiting.length) {
      const now = Date.now();
      onQueued?.({
        position: this.waiting.length + 1,
        holder: this.active && { session: this.active.session, label: this.active.label, runningMs: now - this.active.startedAt },
        queueTimeoutMs,
      });
    }
    this.waiting.push(entry);

    let timer;
    const outcome = await Promise.race([
      turn.then(() => "go"),
      new Promise((resolve) => (timer = setTimeout(() => resolve("timeout"), queueTimeoutMs))),
      ...(gone ? [gone.then(() => "gone")] : []),
    ]);
    clearTimeout(timer);
    this.waiting = this.waiting.filter((e) => e !== entry);

    if (outcome !== "go") {
      // Pass our turn straight on so later callers are not blocked by an abandoned slot.
      turn.then(() => release());
      const holder = this.active;
      throw new BusyError(
        outcome === "timeout"
          ? `1Act is busy: ${holder ? `"${holder.label || holder.session}" has been running for ${Math.round((Date.now() - holder.startedAt) / 1000)}s` : "other agents are queued"}; gave up after waiting ${Math.round(queueTimeoutMs / 1000)}s. Your code did NOT run. Retry later.`
          : "Caller disconnected while queued; code did not run.",
        this.status()
      );
    }

    entry.startedAt = Date.now();
    entry.waitedMs = entry.startedAt - entry.enqueuedAt;
    this.active = entry;
    let released = false;
    const done = () => {
      if (released) return;
      released = true;
      if (this.active === entry) this.active = null;
      release();
    };
    done.waitedMs = entry.waitedMs;
    return done;
  }
}
