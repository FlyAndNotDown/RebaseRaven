// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { pressKey } from "@/test/input";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { P4Header } from "@/components/p4/p4-header";
import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultPrefs } from "@/lib/prefs";
import { setLanguagePreference } from "@/i18n";
let prefs = { ...defaultPrefs };
const updatePrefs = vi.fn(async (next: typeof prefs) => { prefs = next; });
const sync = vi.fn();
const workspace = {
  busy: false,
  reconcile: vi.fn(),
  openClean: vi.fn(),
  openIntegration: vi.fn(),
  setWorkspaceOpen: vi.fn(),
  setConnectionOpen: vi.fn(),
};
vi.mock("@/state/workspace-context", () => ({ useWorkspacePick: () => ({ prefs, updatePrefs }) }));
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => ({ connection: { client: "example" }, ...workspace, sync }) }));
let root: Root, container: HTMLDivElement;
async function render() { await act(async () => root.render(<TooltipProvider><P4Header /></TooltipProvider>)); }
async function open() { await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Get latest"]')!.click()); }
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); setLanguagePreference("en"); stubResizeObserver(); vi.clearAllMocks(); prefs = { ...defaultPrefs }; container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { workspace.busy = false; await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("exposes each workspace action directly and disables it while busy", async () => {
  const actions = [
    ["Reconcile offline changes", workspace.reconcile, []],
    ["Clean workspace", workspace.openClean, []],
    ["Merge / Integrate", workspace.openIntegration, []],
    ["Edit workspace", workspace.setWorkspaceOpen, [true]],
    ["Edit connection", workspace.setConnectionOpen, [true]],
  ] as const;
  await render();
  for (const [label, action, args] of actions) {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await act(async () => button.click());
    expect(action).toHaveBeenCalledExactlyOnceWith(...args);
  }
  workspace.busy = true;
  await render();
  for (const [label] of actions) {
    expect(container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.disabled).toBe(true);
  }
});
it("opens the panel without its option tooltip and keeps focus and hover help available", async () => {
  vi.useFakeTimers();
  await render(); await open();
  const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const checkbox = document.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  expect(panel.getAttribute("aria-label")).toBe("Get latest");
  expect(document.activeElement).toBe(panel);
  await act(async () => vi.advanceTimersByTimeAsync(650));
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  await pressKey(panel, "Tab");
  await act(async () => checkbox.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("After updating");
  await act(async () => panel.focus());
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  await act(async () => checkbox.closest("label")!.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })));
  await act(async () => vi.advanceTimersByTimeAsync(650));
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("After updating");
});
it("saves the automatic resolve choice independently of running a sync and restores it on remount", async () => {
  await render(); await open(); const check = document.querySelector<HTMLButtonElement>('[role="checkbox"]')!; expect(check.getAttribute("data-state")).toBe("unchecked");
  await act(async () => check.click()); expect(updatePrefs).toHaveBeenCalledWith({ ...defaultPrefs, p4AutoResolveAfterSync: true }); expect(sync).not.toHaveBeenCalled();
  await act(async () => root.render(null)); await render(); await open(); expect(document.querySelector('[role="checkbox"]')?.getAttribute("data-state")).toBe("checked");
  const run = [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === "Get latest")!; await act(async () => run.click()); expect(sync).toHaveBeenCalledOnce(); expect(document.querySelector('[role="checkbox"]')).toBeNull();
});
