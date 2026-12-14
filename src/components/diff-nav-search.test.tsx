// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DiffCode } from "@/components/diff-code";
import { DiffNavButtons } from "@/components/diff-nav";
import { DiffSearchBar, DiffSearchScope } from "@/components/diff-search";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { defaultPrefs } from "@/lib/prefs";
import type { FileDiff } from "@/types/git";

vi.mock("@/state/git-context", () => ({
  useGitSelect: (select: (state: unknown) => unknown) => select({ prefs: defaultPrefs }),
}));

it("steps on from where a search jump left the view, not from the last stepped change", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: () => {} });
  const changed = [20, 100, 200];
  const lines = Array.from({ length: 300 }, (_, index) => ({
    kind: changed.includes(index) ? "add" : "context",
    content: index === 180 ? "needle" : `line ${index}`,
    oldLineno: index + 1,
    newLineno: index + 1,
  }));
  const diff: FileDiff = { path: "notes.txt", oldPath: null, binary: false, truncated: false, lines };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TooltipProvider>
      <DiffSearchScope lines={lines.map((line) => line.content)}><DiffNavButtons /><DiffSearchBar /><DiffCode diff={diff} /></DiffSearchScope>
    </TooltipProvider>));
    const viewport = host.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    Object.defineProperty(viewport, "clientHeight", { value: 160 });
    Object.defineProperty(viewport, "scrollHeight", { value: 6000 });
    const jumps: number[] = [];
    Object.assign(viewport, {
      scrollTo: ({ top }: ScrollToOptions) => {
        jumps.push(top!);
        viewport.scrollTop = top!;
        viewport.dispatchEvent(new Event("scroll"));
      },
    });
    const next = () => [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Next change")!;
    await act(async () => next().click());
    expect(jumps).toEqual([340]);

    await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true })));
    const input = document.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "needle");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(viewport.scrollTop).toBeGreaterThan(2000);

    // The view now sits past the second change, so the next one is the third.
    await act(async () => next().click());
    expect(jumps.at(-1)).toBe(200 * 20 - 60);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
