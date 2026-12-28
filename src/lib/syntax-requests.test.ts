import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { packSyntax } from "./syntax-rows";
import type { SyntaxSource } from "./syntax-requests";

const instances: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() { instances.push(this); }
}

const source: SyntaxSource = { kind: "text", language: "typescript", lines: ["const a = 1"] };
const ranges = [[{ start: 0, end: 5, cls: "keyword" }]];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  instances.length = 0;
  vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("drops stale and queued work without misrouting another pane's colors", async () => {
  const { requestSyntax } = await import("./syntax-requests");
  const stale = vi.fn();
  const paint = vi.fn();
  const cancel = requestSyntax(source, stale);
  const skip = requestSyntax(source, stale);
  requestSyntax({ ...source, language: "javascript" }, paint);
  const late = instances[0].onmessage;
  skip();
  cancel();
  expect(instances[0].terminate).toHaveBeenCalledOnce();
  expect(instances[0].onmessage).toBeNull();
  expect(instances[0].onerror).toBeNull();
  expect(instances[0].onmessageerror).toBeNull();
  late?.({ data: packSyntax(ranges) });
  expect(stale).not.toHaveBeenCalled();
  expect(paint).not.toHaveBeenCalled();
  instances[1].onmessage?.({ data: packSyntax(ranges) });
  expect(paint.mock.calls[0][0].at(0)).toEqual(ranges[0]);
});

it("keeps serving queued panes if one paint callback fails", async () => {
  const { requestSyntax } = await import("./syntax-requests");
  const paint = vi.fn();
  requestSyntax(source, () => { throw new Error("Closed view"); });
  requestSyntax({ ...source, language: "javascript" }, paint);
  const worker = instances[0];
  expect(() => worker.onmessage?.({ data: packSyntax(ranges) })).toThrow("Closed view");
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  worker.onmessage?.({ data: packSyntax(ranges) });
  expect(paint).toHaveBeenCalledOnce();
});

it("reuses identical content but not edits or different diff sides", async () => {
  const { requestSyntax } = await import("./syntax-requests");
  const paint = vi.fn();
  requestSyntax(source, paint);
  const worker = instances[0];
  worker.onmessage?.({ data: packSyntax(ranges) });
  requestSyntax({ ...source, lines: [...source.lines] }, paint);
  expect(paint).toHaveBeenCalledTimes(2);
  expect(paint.mock.calls[1][0]).toBe(paint.mock.calls[0][0]);
  expect(worker.postMessage).toHaveBeenCalledOnce();
  requestSyntax({ ...source, lines: ["// changed"] }, paint);
  worker.onmessage?.({ data: packSyntax([[]]) });
  for (const kind of ["delete", "add"]) {
    requestSyntax({ kind: "diff", language: source.language, lines: [{ kind, text: source.lines[0] }] }, paint);
    worker.onmessage?.({ data: packSyntax(ranges) });
  }
  expect(worker.postMessage).toHaveBeenCalledTimes(4);
});

it("releases a stalled worker so the next preview can finish", async () => {
  const { requestSyntax } = await import("./syntax-requests");
  const paint = vi.fn();
  requestSyntax(source, paint);
  requestSyntax(source, paint);
  vi.advanceTimersByTime(5000);
  expect(paint).toHaveBeenCalledWith(null);
  instances[1].onmessage?.({ data: packSyntax(ranges) });
  expect(paint.mock.lastCall?.[0].at(0)).toEqual(ranges[0]);
});

it("reads the same token offsets when module workers are unavailable", async () => {
  vi.stubGlobal("Worker", undefined);
  const { requestSyntax } = await import("./syntax-requests");
  const firstRow = await new Promise(resolve => requestSyntax(source, rows => resolve(rows?.at(0))));
  expect(firstRow).toEqual(expect.arrayContaining(ranges[0]));
});

it("does not retain empty worker failures or very dense results in the shared cache", async () => {
  const { requestSyntax } = await import("./syntax-requests");
  const paint = vi.fn();
  requestSyntax(source, paint);
  const worker = instances[0];
  worker.onmessage?.({ data: null });
  expect(paint).toHaveBeenCalledWith(null);
  requestSyntax(source, paint);
  worker.onmessage?.({ data: packSyntax([Array(60_001).fill(ranges[0][0])]) });
  requestSyntax(source, paint);
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  worker.onmessage?.({ data: packSyntax(ranges) });
  expect(paint.mock.lastCall?.[0].at(0)).toEqual(ranges[0]);
});
