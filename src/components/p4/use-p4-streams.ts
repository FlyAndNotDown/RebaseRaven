import { useEffect, useState } from "react";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { useP4Pick } from "@/state/p4-context";
import type { P4StreamOption } from "@/types/p4";

export function useP4Streams() {
  const { listStreams, connection } = useP4Pick(["listStreams", "connection"]);
  const key = JSON.stringify(connection);
  const [result, setResult] = useState<{ key: string; streams?: P4StreamOption[]; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void listStreams().then(streams => {
      if (active) setResult({ key, streams });
    }).catch((caught: unknown) => {
      if (active) setResult({ key, error: p4DisplayError(caught) });
    });
    return () => { active = false; };
  }, [key, listStreams, attempt]);

  const current = result?.key === key ? result : null;
  function retry() {
    setResult(null);
    setAttempt(value => value + 1);
  }
  return { streams: current?.streams ?? null, loadError: current?.error, retry };
}
