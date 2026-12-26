import { useCallback, useState } from "react";

/** A dialog belongs to one checkout or session. Returning to a previous owner
 * must not revive its form, and a late close must not dismiss a newer form. */
export function useScopedDialog<T>(owner: object | null, closed: T) {
  const [pending, setPending] = useState<{ owner: object; value: T } | null>(null);
  const current = pending?.owner === owner ? pending : null;
  if (pending && !current) setPending(null);

  const set = useCallback((value: T) => {
    if (!owner) return;
    setPending(previous => {
      if (previous && previous.owner !== owner) return previous;
      return value === closed ? null : { owner, value };
    });
  }, [owner, closed]);
  const close = useCallback(() => {
    setPending(previous => previous === current ? null : previous);
  }, [current]);
  return [current ? current.value : closed, set, close] as const;
}
