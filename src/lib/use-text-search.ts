import { useEffect, useMemo, useState } from "react";
import { visibleDiffText } from "./diff-text";
import { indexText, type SearchJob, type TextIndex } from "./text-search";
import { runWorkerTask } from "./worker-task";
import type { FileDiff } from "@/types/diff";

const EMPTY = indexText({ lines: [], query: "", matchCase: false });

export function useTextSearch(source: string[] | FileDiff | null, query: string, matchCase: boolean) {
  const enabled = Boolean(query);
  const lines = useMemo(() => {
    if (!enabled || !source) return [];
    return Array.isArray(source) ? source : source.lines.map(visibleDiffText);
  }, [enabled, source]);
  const job = useMemo(() => {
    if (!query || !lines.length) return null;
    return { lines, query, matchCase };
  }, [lines, query, matchCase]);
  const immediate = useMemo(() => searchSmallInput(job), [job]);
  const [completed, setCompleted] = useState<{ job: SearchJob; index: TextIndex } | null>(null);
  if (completed && completed.job !== job) setCompleted(null);
  useEffect(() => {
    if (!job || immediate) return;
    const controller = new AbortController();
    const { signal } = controller;
    void runWorkerTask(
      () => new Worker(new URL("./text-search-worker.ts", import.meta.url), { type: "module" }),
      job, indexText, signal,
    ).then(index => {
      if (!signal.aborted) setCompleted({ job, index });
    }).catch(() => {
      if (!signal.aborted) setCompleted({ job, index: EMPTY });
    });
    return () => controller.abort();
  }, [job, immediate]);
  const result = immediate ?? (completed?.job === job ? completed.index : null);
  return { matches: result ?? EMPTY, pending: !result };
}

function searchSmallInput(job: SearchJob | null) {
  if (!job) return EMPTY;
  let size = 0;
  for (const line of job.lines) {
    size += line.length + 1;
    if (size > 65_536) return null;
  }
  return indexText(job);
}
