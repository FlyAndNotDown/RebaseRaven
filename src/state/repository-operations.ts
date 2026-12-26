import { LatestPreview } from "./latest-preview";
import type { RefObject } from "react";
import type { RepoSession } from "./session";

export interface GitSessionAccess {
  operations: RepositoryOperations;
  sessionsRef: RefObject<Record<string, RepoSession>>;
  patchSession: (id: string, patch: Partial<RepoSession>) => void;
}

type ReadScope = "workspace" | "commits" | "history" | "stash" | "change";

// A tab can close and reopen at the same path while a native command is running.
// Keep its write queue until it drains, but revoke the old tab's publication rights.
export class RepositoryOperations {
  private sessions = new Map<string, { revision: number; writing: boolean; preview: LatestPreview; reads: Map<ReadScope, AbortController> }>();
  private writes = new Map<string, Promise<void>>();
  private background = new Map<string, AbortController>();

  private session(id: string) {
    let session = this.sessions.get(id);
    if (!session) {
      session = { revision: 0, writing: false, preview: new LatestPreview(), reads: new Map() };
      this.sessions.set(id, session);
    }
    return session;
  }

  close(id: string) {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    if (session) {
      session.preview.cancel();
      for (const request of session.reads.values()) request.abort();
    }
    this.background.get(id)?.abort();
  }

  owner(id: string) {
    const session = this.session(id);
    return () => this.sessions.get(id) === session;
  }

  latestRead(id: string, scope: ReadScope) {
    const { reads } = this.session(id);
    const previous = reads.get(scope);
    const request = new AbortController();
    reads.set(scope, request);
    previous?.abort();
    return request.signal;
  }

  changePreview(id: string) {
    return this.session(id).preview;
  }

  invalidateRead(id: string, scope: ReadScope) {
    if (scope === "change") this.sessions.get(id)?.preview.cancel();
    const reads = this.sessions.get(id)?.reads;
    const request = reads?.get(scope);
    reads?.delete(scope);
    request?.abort();
  }

  pendingWrite(id: string) {
    return this.writes.get(id);
  }

  read(id: string) {
    const session = this.session(id);
    const revision = session.revision;
    const signal = this.latestRead(id, "workspace");
    // A newer read supersedes this one. A write may update only a subset of
    // the snapshot, so a watcher must retain changes that the write interrupted.
    return {
      valid: () => !signal.aborted && !session.writing && session.revision === revision,
      interrupted: () => !signal.aborted && session.revision !== revision,
    };
  }

  write<T>(id: string, obsolete: T, task: (ownsSession: () => boolean) => Promise<T>): Promise<T> {
    this.background.get(id)?.abort();
    return this.enqueueWrite(id, obsolete, task);
  }

  async backgroundWrite(id: string, task: (ownsSession: () => boolean, signal: AbortSignal) => Promise<void>) {
    if (this.writes.has(id)) return;
    const controller = new AbortController();
    this.background.set(id, controller);
    try {
      await this.enqueueWrite(id, undefined, (ownsSession) => task(ownsSession, controller.signal));
    } finally {
      if (this.background.get(id) === controller) this.background.delete(id);
    }
  }

  private enqueueWrite<T>(id: string, obsolete: T, task: (ownsSession: () => boolean) => Promise<T>): Promise<T> {
    const session = this.session(id);
    const ownsSession = () => this.sessions.get(id) === session;
    const run = async () => {
      if (!ownsSession()) return obsolete;
      session.writing = true;
      session.revision++;
      try {
        return await task(ownsSession);
      } finally {
        session.writing = false;
        session.revision++;
      }
    };
    const previous = this.writes.get(id);
    const result = (previous ? previous.then(run) : run()).finally(() => {
      if (this.writes.get(id) === tail) this.writes.delete(id);
    });
    const tail = result.then(() => {}, () => {});
    this.writes.set(id, tail);
    return result;
  }
}
