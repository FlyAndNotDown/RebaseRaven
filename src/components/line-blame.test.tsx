// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { deferred } from "@/test/deferred";
import { stubResizeObserver } from "@/test/resize-observer";
import type { FileDiff } from "@/types/diff";
import type { BlameHunk } from "@/types/git";
import { DiffBlame, readDiffCredits, useDiffBlame } from "./line-blame";
import { DiffCode } from "./diff-code";
import { TooltipProvider } from "./ui/tooltip";

const diff: FileDiff = {
  path: "file.txt", binary: false, oldPath: null, truncated: false,
  lines: [
    { kind: "delete", oldLineno: 9, newLineno: null, content: "old" },
    { kind: "add", oldLineno: null, newLineno: 6, content: "added" },
    { kind: "context", oldLineno: 10, newLineno: 7, content: "kept" },
  ],
};
const old = { start: 8, count: 2, author: "Alice", time: 100, commitId: "aaaaaaa" };
const next = { start: 5, count: 2, author: "Bob", time: 200, commitId: "bbbbbbb" };
function Toggle() { return useDiffBlame()?.toggle; }
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  setLanguagePreference("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const render = (oid: string, split = false) => act(async () => root.render(<TooltipProvider>
  <DiffBlame diff={diff} source={{ kind: "git", repoPath: "/repo", source: { kind: "commit", oid, path: diff.path, oldPath: null } }}>
    <Toggle /><DiffCode diff={diff} split={split} />
  </DiffBlame>
</TooltipProvider>));
const toggle = () => act(async () => host.querySelector<HTMLButtonElement>("button[aria-pressed]")!.click());

it("reads only on demand and uses each revision's line numbers in unified and split diffs", async () => {
  const blame = vi.spyOn(gitApi, "diffBlame").mockImplementation(async (_, __, before) => [before ? old : next]);
  const message = vi.spyOn(gitApi, "getCommitMessage").mockResolvedValue("Fix a line");
  await render("one");
  expect(blame).not.toHaveBeenCalled();
  await toggle();
  expect(host.textContent).toContain("Alice");
  expect(host.textContent).toContain("Bob");
  expect(message).not.toHaveBeenCalled();
  await render("one", true);
  expect(host.textContent?.match(/Alice/g)).toHaveLength(2);
  expect(blame).toHaveBeenCalledTimes(2);
  const button = host.querySelector<HTMLButtonElement>('button[aria-label^="Bob"]')!;
  await act(async () => button.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("Fix a line");
  await act(async () => button.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Fix a line");
  expect(message).toHaveBeenCalledWith("/repo", next.commitId);
});

it("cancels previous requests and drops late results on revision changes and close", async () => {
  const late = deferred<BlameHunk[]>();
  const blame = vi.spyOn(gitApi, "diffBlame").mockImplementation(async (_, source) =>
    source.kind === "commit" && source.oid === "one" ? late.promise : [next]);
  await render("one");
  await toggle();
  await render("two");
  expect(blame.mock.calls[0][3].aborted).toBe(true);
  await act(async () => late.resolve([old]));
  expect(host.textContent).not.toContain("Alice");
  expect(host.textContent).toContain("Bob");
  await toggle();
  expect(host.textContent).not.toContain("Bob");
  expect(blame.mock.calls[2][3].aborted).toBe(true);
});

it.each(["opened", "shelf"] as const)("uses only the base revision for %s files", async kind => {
  const blame = vi.spyOn(p4Api, "diffBlame").mockResolvedValue([
    { line: 10, change: "42", user: "Ryan", time: "100", content: "kept" },
  ]);
  const lookup = await readDiffCredits({
    kind: "perforce", connection: { root: "/test", user: "", client: "", charset: "", stream: null, server: "", port: "" },
    source: { kind, path: "//depot/file.txt", changeId: "50" },
  }, diff, new AbortController().signal);
  expect(blame).toHaveBeenCalledTimes(1);
  expect(blame.mock.calls[0][2]).toBe(true);
  expect(lookup(diff.lines[1], false)).toBeNull();
  expect(lookup(diff.lines[2], false)?.id).toBe("42");
});
