// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DiffLines } from "@/components/diff-viewer";
import { DiffNavButtons } from "@/components/diff-nav";
import { DiffSearchScope } from "@/components/diff-search";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { defaultPrefs } from "@/lib/prefs";
import type { FileDiff } from "@/types/git";

vi.mock("@/state/git-context", () => ({
  useGitSelect: (select: (state: unknown) => unknown) => select({ prefs: defaultPrefs }),
  useGitPick: () => ({ prefs: defaultPrefs }),
}));

vi.mock("@/state/workspace-context", () => ({
  useWorkspaceSelect: (select: (state: unknown) => unknown) => select({ prefs: defaultPrefs }),
}));

const ROW = 20;
const starts = [40, 400, 900, 1500, 2100, 2200, 2900, 3500, 4100, 4600, 5000, 5150];
function bigDiff(): FileDiff {
  const lines = [] as FileDiff["lines"];
  for (let i = 0; i < 5208; i += 1) {
    const kind = starts.includes(i) ? "add" : "context";
    lines.push({ kind, content: `line ${i} ` + "x".repeat(i % 7 === 0 ? 400 : 20), oldLineno: i, newLineno: i });
  }
  return { path: "AABBTree.h", oldPath: null, binary: false, truncated: false, lines };
}

for (const split of [false, true]) it(`steps through every change of a long diff, one press at a time (split=${split})`, async () => {
  setLanguagePreference("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const observers: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { observers.push(callback); } observe() {} unobserve() {} disconnect() {} });
  let width = 1400;
  const tops = new WeakMap<Element, number>();
  Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 800 });
  Object.defineProperty(Element.prototype, "scrollHeight", { configurable: true, get: () => 5208 * ROW });
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) { return tops.get(this) ?? 0; },
    set(this: Element, value: number) { tops.set(this, value); },
  });
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value(this: Element, options: { top: number }) {
      tops.set(this, options.top);
      this.dispatchEvent(new Event("scroll"));
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const diff = bigDiff();
  try {
    const show = (shown: FileDiff) => act(async () => root.render(<TooltipProvider><DiffSearchScope lines={shown.lines.map((line) => line.content)}>
      <DiffNavButtons /><DiffLines diff={shown} split={split} />
    </DiffSearchScope></TooltipProvider>));
    await show(diff);
    const next = () => [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Next change")!;
    for (let press = 0; press < starts.length; press += 1) {
      expect(next().disabled, `press ${press + 1} disabled`).toBe(false);
      await act(async () => next().click());
      if (press === 2) {
        // The same file read again, while the pane is resized once more.
        await show({ ...diff, lines: diff.lines.map((line) => ({ ...line })) });
        width = 900;
        await act(async () => observers.forEach((callback) => callback()));
      }
      if (press === 0) {
        // Measuring the pane changes the estimated row heights, and with them every block's position.
        width = 420;
        await act(async () => observers.forEach((callback) => callback()));
      }
    }
    expect(next().disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
