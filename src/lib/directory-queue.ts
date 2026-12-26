/** Invalidated native reads still occupy slots until they actually settle. */
export class DirectoryQueue<T> {
  private readonly jobs = new Map<string, Promise<T>>();
  private waiting: ((run: boolean) => void)[] = [];
  private running = 0;
  private controller = new AbortController();

  private readonly limit: number;
  constructor(limit = 4) { this.limit = limit; }

  get busy() { return this.jobs.size > 0; }
  get signal() { return this.controller.signal; }

  reset() {
    this.controller.abort();
    this.controller = new AbortController();
    this.jobs.clear();
    for (const wake of this.waiting.splice(0)) wake(false);
  }

  run(path: string, read: (signal: AbortSignal) => Promise<T>) {
    const existing = this.jobs.get(path);
    if (existing) return existing;
    const signal = this.signal;
    const job = this.start(signal, read).finally(() => {
      if (!signal.aborted) this.jobs.delete(path);
    });
    this.jobs.set(path, job);
    return job;
  }

  private async start(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
    if (this.running < this.limit) this.running++;
    else {
      const admitted = await new Promise<boolean>(resolve => this.waiting.push(resolve));
      if (!admitted) throw signal.reason;
    }
    try {
      signal.throwIfAborted();
      const result = await read(signal);
      signal.throwIfAborted();
      return result;
    } finally {
      const next = this.waiting.shift();
      if (next) next(true);
      else this.running--;
    }
  }
}
