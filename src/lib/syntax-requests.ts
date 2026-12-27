import { localSyntaxRows, syntaxRows, type PackedSyntax, type SyntaxRows } from "./syntax-rows";

export type SyntaxSource =
  | { kind: "text"; language: string; lines: string[] }
  | { kind: "diff"; language: string; lines: { kind: string; text: string }[] };

type Ranges = SyntaxRows | null;
type Request = { source: SyntaxSource; paint: (ranges: Ranges) => void };

// Bound retained text and token objects independently. Compare actual input,
// including the diff sides, so edits at the same path never reuse stale colors.
const cache = new Map<string, SyntaxRows>();
function cacheKey(source: SyntaxSource) {
  if (source.lines.length > 10_000) return null;
  let size = 0;
  for (const line of source.lines) {
    size += typeof line === "string" ? line.length : line.text.length;
    if (size > 250_000) return null;
  }
  return JSON.stringify([source.kind, source.language, source.lines]);
}

// Serialize jobs across panes. Removing a queued request costs no worker time,
// and terminating a running job interrupts even a long Prism regex.
const queue: Request[] = [];
let worker: Worker | null = null;
let active: Request | null = null;
let deadline: ReturnType<typeof setTimeout> | undefined;

function detachRequest() {
  clearTimeout(deadline);
  if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null;
}

function stopWorker() {
  detachRequest();
  worker?.terminate();
  worker = null;
}

function processNext() {
  if (active) return;
  const request = queue.shift();
  if (!request) return;
  active = request;
  const key = cacheKey(request.source);
  const finish = (ranges: Ranges) => {
    if (active !== request) return;
    active = null;
    detachRequest();
    if (key && ranges && ranges.tokenCount <= 60_000) {
      cache.delete(key);
      cache.set(key, ranges);
      if (cache.size > 4) cache.delete(cache.keys().next().value!);
    }
    try {
      request.paint(ranges);
    } finally {
      processNext();
    }
  };
  const hit = key && cache.get(key);
  if (hit) {
    finish(hit);
    return;
  }

  // Some embedded browsers cannot start module workers. Keep their previous
  // deferred highlighting behavior without delaying the initial text render.
  const fallback = () => {
    if (active !== request) return;
    stopWorker();
    void import("./highlight").then(({ highlightSource }) => {
      if (active !== request) return;
      const rows = highlightSource(request.source);
      finish(rows && localSyntaxRows(rows));
    }).catch(() => finish(null));
  };
  try {
    worker ??= new Worker(new URL("./syntax-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<PackedSyntax | null>) => finish(data && syntaxRows(data));
    worker.onerror = fallback;
    worker.onmessageerror = fallback;
    worker.postMessage(request.source);
    // One pathological grammar must not starve other panes.
    deadline = setTimeout(() => {
      stopWorker();
      finish(null);
    }, 5000);
  } catch {
    fallback();
  }
}

export function requestSyntax(source: SyntaxSource, paint: Request["paint"]) {
  const request = { source, paint };
  queue.push(request);
  processNext();
  return () => {
    if (active === request) {
      active = null;
      stopWorker();
      processNext();
    } else {
      const index = queue.indexOf(request);
      if (index >= 0) queue.splice(index, 1);
    }
  };
}
