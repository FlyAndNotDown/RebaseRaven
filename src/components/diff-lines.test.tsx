// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiffSearchScope } from "@/components/diff-search";
import type { DiffLineActions } from "@/components/diff-code";
import { DiffLines } from "@/components/diff-viewer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { p4ComparisonDiff } from "@/lib/p4-comparison";
import { deferred } from "@/test/deferred";
import { pressKey } from "@/test/input";
import type { FileDiff } from "@/types/diff";

vi.mock("@/state/workspace-context", () => ({ useWorkspaceSelect: () => false }));

let host: HTMLDivElement;
let root: Root;
const onApply = vi.fn<DiffLineActions["onApply"]>();
const actions = { staged: false, allowDiscard: true, onApply };
beforeEach(() => {
  setLanguagePreference("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  onApply.mockReset().mockResolvedValue(true);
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

function sample(content = "reviewed"): FileDiff {
  return {
    path: "file.txt", oldPath: null, binary: false, truncated: false, fingerprint: content,
    lines: [
      { kind: "hunk", content: "@@ -0,0 +1 @@", oldLineno: null, newLineno: null },
      { kind: "add", content, oldLineno: null, newLineno: 1 },
    ],
  };
}

async function render(diff: FileDiff, controls: DiffLineActions | null = actions, split = false) {
  await act(async () => root.render(<TooltipProvider><DiffSearchScope lines={diff}>
    <DiffLines diff={diff} lineActions={controls ?? undefined} split={split} />
  </DiffSearchScope></TooltipProvider>));
}

function button(label: string) {
  const item = [...host.querySelectorAll("button")].find(node => node.textContent === label);
  expect(item, label).toBeDefined();
  return item!;
}

const click = (label: string) => act(async () => button(label).click());
const lines = () => [...host.querySelectorAll<HTMLElement>('[role="checkbox"]')];
const checked = () => lines().map(line => line.getAttribute("aria-checked") === "true");

it.each([false, true])("keeps only line numbers in the gutter and preserves source signs (split: %s)", async split => {
  if (split) vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const diff = sample();
  diff.lines = [
    { kind: "delete", content: "-previous", oldLineno: 7, newLineno: null },
    { kind: "add", content: "+current", oldLineno: null, newLineno: 9 },
  ];
  await render(diff, actions, split);
  expect(lines().map(line => line.textContent)).toEqual(["7", "9"]);
  expect(lines().map(line => line.title)).toEqual(["Deleted line", "Added line"]);
  await render(diff, null, split);
  expect(host.querySelector('[role="deletion"]')?.textContent).toBe("-previous");
  expect(host.querySelector('[role="insertion"]')?.textContent).toBe("+current");
});

it("dismisses pending discard when the same file and line are replaced", async () => {
  await render(sample());
  await click("Discard hunk");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await render(sample("later edit"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onApply).not.toHaveBeenCalled();
});

it("stages a changed line selected with the keyboard", async () => {
  await render(sample());
  const [line] = lines();
  expect(line.tabIndex).toBe(0);
  expect(await pressKey(line, " ")).toBe(true);
  expect(checked()).toEqual([true]);
  await click("Stage lines");
  expect(onApply).toHaveBeenCalledWith("stage", [{ old: null, new: 1 }]);
  expect(checked()).toEqual([false]);
});

it("does not restore stale picks or hidden endings when revisiting the same diff object", async () => {
  const source = p4ComparisonDiff({ kind: "text", path: "sample.txt", before: "a\r\nb\r\n", after: "a\nc\n" });
  const toggle = () => act(async () => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click());
  await render(source);
  await pressKey(lines()[0], " ");
  expect(checked()[0]).toBe(true);
  await toggle();
  expect(lines()).toHaveLength(0);
  await toggle();
  expect(checked()[0]).toBe(false);
  await toggle();
  await render({ ...source, path: "another.txt" });
  await render(source);
  expect(checked()[0]).toBe(false);
});

it.each([null, { ...actions, staged: true, allowDiscard: false }, { ...actions, allowDiscard: false }])(
  "withdraws a discard confirmation when the current actions no longer allow it (%#)", async controls => {
    const diff = sample();
    await render(diff);
    await pressKey(lines()[0], "Enter");
    await click("Discard lines");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await render(diff, controls);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await render(diff);
    if (!controls || controls.staged) expect(checked()).toEqual([false]);
    expect(onApply).not.toHaveBeenCalled();
  },
);

it("keeps picks on a failed apply and clears them only after a successful retry", async () => {
  const active = deferred<boolean>();
  onApply.mockReturnValueOnce(active.promise);
  await render(sample());
  await pressKey(lines()[0], "Enter");
  await click("Stage lines");
  expect(button("Stage lines").disabled).toBe(true);
  await pressKey(lines()[0], " ");
  await click("Stage lines");
  expect(onApply).toHaveBeenCalledOnce();
  await act(async () => active.resolve(false));
  expect(checked()).toEqual([true]);
  await click("Stage lines");
  expect(onApply).toHaveBeenCalledTimes(2);
  expect(checked()).toEqual([false]);
});

it("unstages only changed lines in patch order for a backwards range across hunks", async () => {
  const diff = sample();
  diff.lines = [
    { kind: "hunk", content: "@@ -1,2 +1,2 @@", oldLineno: null, newLineno: null },
    { kind: "delete", content: "before", oldLineno: 1, newLineno: null },
    { kind: "add", content: "after", oldLineno: null, newLineno: 1 },
    { kind: "context", content: "plain", oldLineno: 2, newLineno: 2 },
    { kind: "hunk", content: "@@ -12 +12,2 @@", oldLineno: null, newLineno: null },
    { kind: "context", content: "later", oldLineno: 12, newLineno: 12 },
    { kind: "add", content: "last", oldLineno: null, newLineno: 13 },
  ];
  await render(diff, { ...actions, staged: true, allowDiscard: false });
  await pressKey(lines()[2], "Enter");
  await pressKey(lines()[0], " ", { shiftKey: true });
  expect(checked()).toEqual([true, true, true]);
  await click("Unstage lines");
  expect(onApply).toHaveBeenCalledExactlyOnceWith("unstage", [
    { old: 1, new: null }, { old: null, new: 1 }, { old: null, new: 13 },
  ]);
  expect(checked()).toEqual([false, false, false]);
});

it("keeps a delayed hunk apply tied to its original file during a switch", async () => {
  const pending = deferred<boolean>();
  onApply.mockReturnValueOnce(pending.promise);
  await render(sample());
  await click("Stage hunk");
  const other = { ...sample("new"), path: "other.txt" };
  await render(other);
  expect(checked()).toEqual([false]);
  await act(async () => pending.resolve(true));
  expect(onApply).toHaveBeenCalledExactlyOnceWith("stage", [{ old: null, new: 1 }]);
  expect(host.textContent).toContain("new");
  expect(button("Stage hunk").disabled).toBe(false);
});
