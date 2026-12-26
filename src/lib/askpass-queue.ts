export interface AskpassPrompt {
  id: number;
  prompt: string;
  activityId: string | null;
}

/** Remove requests before answering so finished activities cannot release them twice. */
export function createAskpassQueue(
  answer: (id: number, value: string | null) => Promise<unknown>,
  cancelActivity: (activityId: string) => Promise<unknown> = async () => undefined,
) {
  let prompts: AskpassPrompt[] = [];
  const cancelling = new Map<string, Set<number>>();
  const listeners = new Set<() => void>();
  function update(next: AskpassPrompt[]) {
    prompts = next;
    for (const listener of listeners) listener();
  }
  function reply(id: number, value: string | null) {
    void answer(id, value).catch(() => undefined);
  }
  return {
    getSnapshot: () => prompts,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    enqueue(prompt: AskpassPrompt) {
      const waiting = prompt.activityId && cancelling.get(prompt.activityId);
      if (waiting) {
        waiting.add(prompt.id);
        return;
      }
      if (!prompts.some((item) => item.id === prompt.id)) update([...prompts, prompt]);
    },
    async respond(id: number, value: string | null) {
      const prompt = prompts.find((item) => item.id === id);
      if (!prompt) return;
      const owner = prompt.activityId;
      if (value !== null || !owner) {
        update(prompts.filter(item => item.id !== id));
        reply(id, value);
        return;
      }
      // Parallel helpers may have queued more prompts for this same transfer.
      // Stop the owner before any helper observes an empty response.
      const waiting = new Set(prompts.filter(item => item.activityId === owner).map(item => item.id));
      cancelling.set(owner, waiting);
      update(prompts.filter(item => item.activityId !== owner));
      try {
        await cancelActivity(owner);
      } catch {
        // The credential waiters must still be released if cancellation failed.
      }
      cancelling.delete(owner);
      for (const pending of waiting) reply(pending, null);
    },
    releaseInactive(activities: ReadonlySet<string>) {
      const expired = prompts.filter((item) => item.activityId && !activities.has(item.activityId));
      if (expired.length === 0) return;
      const expiredIds = new Set(expired.map((item) => item.id));
      update(prompts.filter((item) => !expiredIds.has(item.id)));
      for (const item of expired) reply(item.id, null);
    },
    dispose() {
      const pending = prompts;
      update([]);
      for (const item of pending) reply(item.id, null);
    },
  };
}
