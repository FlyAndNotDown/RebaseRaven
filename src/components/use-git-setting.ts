import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/git";

// A Git config section is saved as a whole. Serialize writes so a slow blur
// cannot overwrite a newer edit, and flush any pending debounce on close.
export function useGitSetting<T extends { [K in keyof T]: string }>(initial: T, write: (value: T) => Promise<T>) {
  const [value, setValue] = useState(initial);
  const [ready, setReady] = useState(false);
  const draft = useRef(initial);
  const saved = useRef(initial);
  const pending = useRef<Promise<void> | null>(null);
  const timer = useRef<number | null>(null);

  const beginRead = useCallback(() => {
    const before = draft.current;
    const saving = pending.current;
    return (data: T | null) => {
      setReady(data !== null);
      if (!data || saving || pending.current || before !== draft.current || before !== saved.current) return;
      saved.current = draft.current = data;
      setValue(data);
    };
  }, []);

  const flush = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const next = draft.current;
    if (next === saved.current) return;
    const previous = saved.current;
    saved.current = next;
    const task = (pending.current ?? Promise.resolve()).then(async () => {
      try {
        await write(next);
      } catch (error) {
        if (saved.current === next) saved.current = previous;
        toast.error(errorMessage(error));
      } finally {
        if (pending.current === task) pending.current = null;
      }
    });
    pending.current = task;
  }, [write]);

  useEffect(() => flush, [flush]);

  function change(key: keyof T, text: string, delay?: number) {
    setValue(current => ({ ...current, [key]: text }));
    const trimmed = text.trim();
    if (draft.current[key] !== trimmed) draft.current = { ...draft.current, [key]: trimmed };
    if (delay === undefined) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (delay === 0) flush();
    else timer.current = window.setTimeout(flush, delay);
  }

  return { value, ready, beginRead, change, flush };
}
