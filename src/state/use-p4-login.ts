import { useCallback, useRef, useState, type RefObject } from "react";
import { p4Api } from "@/lib/p4";
import type { P4Connection } from "@/types/p4";
import type { P4Dialogs } from "./p4-dialogs";
import type { P4Session } from "./p4-session";
import { canRemember, rememberPassword } from "./p4-credentials";
import { LoginCancelled, withP4Login } from "./p4-requests";

const idle: P4Dialogs["login"] = { open: false, id: 0, client: "", port: "", user: "", finish: () => {} };

export function useP4Login(
  session: RefObject<P4Session | null>,
  cache: RefObject<ReadonlyMap<string, P4Session>>,
) {
  const [login, setLogin] = useState(idle);
  const pending = useRef<typeof idle.finish | null>(null);
  const sequence = useRef(0);
  const signingIn = useRef(new WeakMap<P4Connection, Promise<boolean>>());
  const cancelLogin = useCallback(() => pending.current?.(null), []);

  const askPassword = useCallback(({ client, port, user }: P4Connection) => {
    cancelLogin();
    return new Promise<{password: string; remember: boolean} | null>(resolve => {
      function finish(password: string | null, remember = false) {
        if (pending.current !== finish) return;
        pending.current = null;
        setLogin(idle);
        resolve(password ? {password, remember} : null);
      }
      pending.current = finish;
      setLogin({ open: true, id: ++sequence.current, client, port, user, finish });
    });
  }, [cancelLogin]);

  const signIn = useCallback(async (connection: P4Connection, current: () => boolean) => {
    if (canRemember(connection) && await p4Api.trySavedLogin(connection)) return true;
    if (!current()) return false;
    const answer = await askPassword(connection);
    if (!answer || !current()) return false;
    if (answer.remember) await rememberPassword({ ...connection, password: answer.password });
    else await p4Api.login(connection, answer.password);
    return true;
  }, [askPassword]);

  // Share the automatic attempt and any fallback prompt across concurrent reads.
  const guard = useCallback(<T,>(connection: P4Connection, request: () => Promise<T>) =>
    withP4Login(request, async () => {
      const owner = session.current;
      if (owner?.connection !== connection) throw new LoginCancelled();
      let active = signingIn.current.get(connection);
      if (!active) {
        active = signIn(connection, () => session.current?.connection === connection)
          .finally(() => signingIn.current.delete(connection));
        signingIn.current.set(connection, active);
      }
      // A retry may be a write. Reopening the same workspace is a new session.
      if (!await active || cache.current.get(owner.tabId)?.connection !== connection) throw new LoginCancelled();
    }), [cache, session, signIn]);

  return { login, signIn, cancelLogin, guard };
}
