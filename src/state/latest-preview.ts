/** One active read and one replacement per pane. A burst in the same turn
 * starts only its last read. Wait for native cleanup before starting another. */
export class LatestPreview {
  private owner?: AbortController;
  private running?: Promise<void>;

  cancel() {
    this.owner?.abort();
    this.owner = undefined;
  }

  async run<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    this.cancel();
    const owner = new AbortController();
    this.owner = owner;
    try {
      await this.running;
      if (owner.signal.aborted) return;
      const task = read(owner.signal);
      // A cancelled reader may finish late. Keep only its completion signal.
      this.running = task.then(() => {}, () => {});
      const value = await task;
      if (!owner.signal.aborted) return value;
    } catch (error) {
      if (!owner.signal.aborted) throw error;
    } finally {
      if (this.owner === owner) {
        this.owner = undefined;
        this.running = undefined;
      }
    }
  }
}
