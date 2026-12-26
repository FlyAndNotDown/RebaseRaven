import { useEffect, useEffectEvent, useState } from "react";

export function useFileQuery<T>(
  scope: string,
  query: string,
  run: (query: string, signal: AbortSignal) => Promise<T>,
  delay = 200,
) {
  const [settled, setSettled] = useState<{ scope: string; needle: string; value: T | null } | null>(null);
  const search = useEffectEvent(run);
  const needle = query.trim();

  useEffect(() => {
    if (!needle || !scope) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      const value = await search(needle, signal).catch(() => null);
      if (!signal.aborted) setSettled({ scope, needle, value });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      // Returning to this term must start a new search after success or failure.
      setSettled(current => current?.scope === scope && current.needle === needle ? null : current);
    };
  }, [needle, scope, delay]);

  const active = Boolean(needle && scope);
  const current = settled?.needle === needle && settled.scope === scope;
  return {
    active,
    searching: active && !current,
    result: current ? settled.value : null,
  };
}
