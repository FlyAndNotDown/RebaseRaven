import { useCallback, useRef, useState, type RefObject } from "react";
import { p4Api } from "@/lib/p4";
import type { P4Connection } from "@/types/p4";
import type { P4Dialogs } from "./p4-dialogs";
import type { P4Session } from "./p4-session";
import { LoginCancelled, withP4Login } from "./p4-requests";

const idle: P4Dialogs["login"] = { open: false, id: 0, client: "", port: "", finish: () => {} };

export function useP4Login(
  session: RefObject<P4Session | null>,
  cache: RefObject<ReadonlyMap<string, P4Session>>,
) {
  const [login, setLogin] = useState(idle);
  const pending = useRef<typeof idle.finish | null>(null);
  const sequence = useRef(0);
  const signingIn = useRef(new WeakMap<P4Connection, Promise<void>>());
  const cancelLogin = useCallback(() => pending.current?.(null), []);

  const askPassword = useCallback(({ client, port }: P4Connection) => {
    cancelLogin();
    return new Promise<string | null>(resolve => {
      function finish(password: string | null) {
        if (pending.current !== finish) return;
        pending.current = null;
        setLogin(idle);
        resolve(password);
      }
      pending.current = finish;
      setLogin({ open: true, id: ++sequence.current, client, port, finish });
    });
  }, [cancelLogin]);

  // Concurrent requests can discover the same expired ticket. Share the prompt
  // and the login command, then let each caller retry its own request.
  const guard = useCallback(<T,>(connection: P4Connection, request: () => Promise<T>) =>
    withP4Login(request, async () => {
      const owner = session.current;
      if (owner?.connection !== connection) throw new LoginCancelled();
      let active = signingIn.current.get(connection);
      if (!active) {
        active = askPassword(connection).then(async password => {
          if (!password || session.current?.connection !== connection) throw new LoginCancelled();
          await p4Api.login(connection, password);
        }).finally(() => signingIn.current.delete(connection));
        signingIn.current.set(connection, active);
      }
      await active;
      // A retry may be a write. Reopening the same workspace is a new session.
      if (cache.current.get(owner.tabId)?.connection !== connection) throw new LoginCancelled();
    }), [askPassword, cache, session]);

  return { login, askPassword, cancelLogin, guard };
}
