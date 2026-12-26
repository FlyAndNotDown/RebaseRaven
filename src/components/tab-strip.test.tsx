// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { tabFromPath, type AppTab } from "@/state/session";
import { TabStrip } from "./tab-strip";
import { TooltipProvider } from "./ui/tooltip";

const tabs = [
  tabFromPath("/team/core"),
  tabFromPath("/other/core"),
  tabFromPath("/data", "Assets", "perforce"),
  tabFromPath("/tools"),
];
const actions = {
  setActiveTab: vi.fn(),
  closeTab: vi.fn(),
  reorderTabs: vi.fn(),
  onOpenWelcome: vi.fn(),
};
let root: Root;
let host: HTMLDivElement;
let width: number;
const tabWidths = new Map<string, number>();
const observers = new Set<() => void>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: () => void) {}
    observe() { observers.add(this.callback); }
    unobserve() { observers.delete(this.callback); }
    disconnect() { observers.delete(this.callback); }
  });
  setLanguagePreference("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  width = 640;
  tabWidths.clear();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this === host.firstElementChild ? width : tabWidths.get(this.textContent ?? "") ?? 100;
    return new DOMRect(0, 0, size, 32);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  observers.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function render(active = tabs[0].id, items: AppTab[] = tabs) {
  await act(async () => root.render(
    <TooltipProvider>
      <TabStrip tabs={items} activeTabId={active} {...actions} />
    </TooltipProvider>,
  ));
}

const visible = () => [...host.querySelectorAll<HTMLElement>("[data-tab-id]")];
const labels = () => visible().map(node => node.textContent);
const menu = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

async function openMenu() {
  await act(async () => {
    host.querySelector('[aria-haspopup="menu"]')!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
}

it("keeps the welcome action separate and disambiguates repository names", async () => {
  await render("welcome", [{ kind: "welcome", id: "welcome" }, ...tabs]);
  expect(labels()).toEqual(["core (team)", "core (other)", "Assets", "tools"]);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Welcome"]')!.click());
  expect(actions.onOpenWelcome).toHaveBeenCalledOnce();
  await render("welcome", []);
  expect(visible()).toHaveLength(0);
  expect(host.querySelector('[aria-haspopup="menu"]')).toBeNull();
  expect(host.querySelectorAll("button")).toHaveLength(1);
});

it("keeps the active repository visible across resizes and lists the others in order", async () => {
  width = 360;
  await render(tabs[3].id);
  expect(labels()).toEqual(["core (team)", "tools"]);
  expect(host.querySelector('[aria-haspopup="menu"]')?.textContent).toBe("2");
  expect(menu()).toHaveLength(0);
  await openMenu();
  expect(menu().map(item => item.textContent)).toEqual(["core (other)", "Assets"]);
  await act(async () => menu()[1].click());
  expect(actions.setActiveTab).toHaveBeenCalledExactlyOnceWith(tabs[2].id);
  await render(tabs[2].id);
  expect(labels()).toEqual(["core (team)", "Assets"]);
  width = 640;
  await act(async () => observers.forEach(update => update()));
  expect(labels()).toEqual(["core (team)", "core (other)", "Assets", "tools"]);
  expect(host.querySelector('[aria-haspopup="menu"]')).toBeNull();
});

it("closes a hidden tab without selecting it", async () => {
  width = 360;
  await render();
  await openMenu();
  await act(async () => menu()[0].querySelector<HTMLButtonElement>('[aria-label="Close Assets"]')!.click());
  expect(actions.closeTab).toHaveBeenCalledExactlyOnceWith(tabs[2].id);
  expect(actions.setActiveTab).not.toHaveBeenCalled();
});

it("makes room for a wider active tab when switching to a hidden repository", async () => {
  width = 360;
  tabWidths.set("tools", 208);
  await render();
  expect(labels()).toEqual(["core (team)", "core (other)"]);
  await render(tabs[3].id);
  expect(labels()).toEqual(["tools"]);
  expect(host.querySelector('[aria-haspopup="menu"]')?.textContent).toBe("3");
  width = 465;
  await act(async () => observers.forEach(update => update()));
  expect(labels()).toEqual(["core (team)", "tools"]);
  await render("welcome");
  expect(labels()).toEqual(["core (team)", "core (other)", "Assets"]);
});

it("reserves the strip padding and gaps around the welcome and window drag controls", async () => {
  width = 480;
  await render();
  expect(labels()).toEqual(["core (team)", "core (other)", "Assets"]);
  width = 488;
  await act(async () => observers.forEach(update => update()));
  expect(visible()).toHaveLength(4);
  tabWidths.set("Assets", 100.25);
  await act(async () => observers.forEach(update => update()));
  expect(visible()).toHaveLength(3);
});

it("limits mounted controls and width reads to the visible part of a large session", async () => {
  width = 360;
  const items = Array.from({ length: 500 }, (_, index) => tabFromPath(`/repo-${index}`));
  const reads = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  await render(items[499].id, items);
  expect(labels()).toEqual(["repo-0", "repo-499"]);
  expect(host.querySelector('[aria-haspopup="menu"]')?.textContent).toBe("498");
  expect(host.querySelectorAll("button")).toHaveLength(6);
  expect(reads.mock.calls.length).toBeLessThan(10);
});

it("supports selection, middle click and the separate close button", async () => {
  await render();
  const select = visible()[1].querySelector("button")!;
  await act(async () => select.click());
  expect(actions.setActiveTab).toHaveBeenCalledExactlyOnceWith(tabs[1].id);
  await act(async () => {
    select.dispatchEvent(new MouseEvent("auxclick", { button: 2, bubbles: true }));
    select.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
    visible()[2].querySelector<HTMLButtonElement>('[aria-label="Close Assets"]')!.click();
  });
  expect(actions.closeTab.mock.calls).toEqual([[tabs[1].id], [tabs[2].id]]);
  expect(actions.setActiveTab).toHaveBeenCalledOnce();
});

async function pointer(target: EventTarget, type: string, pointerId: number, clientX: number) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, clientX, button: 0, buttons: 1 }));
  });
}

it("reorders only for the pointer that started the drag and stops on release", async () => {
  await render();
  await pointer(visible()[1], "pointerdown", 7, 20);
  await pointer(window, "pointermove", 7, 25);
  await pointer(window, "pointermove", 9, 600);
  expect(actions.reorderTabs).not.toHaveBeenCalled();
  await pointer(visible()[2], "pointerdown", 9, 20);
  await pointer(window, "pointerup", 9, 20);
  expect(actions.setActiveTab).toHaveBeenCalledExactlyOnceWith(tabs[1].id);
  await pointer(window, "pointermove", 7, 600);
  expect(actions.reorderTabs).toHaveBeenCalledExactlyOnceWith(tabs[1].id, tabs[3].id, "after");
  await pointer(window, "pointerup", 7, 600);
  await pointer(window, "pointermove", 7, 0);
  expect(actions.reorderTabs).toHaveBeenCalledOnce();
});

it.each(["pointercancel", "blur"])("stops reordering after %s", async (type) => {
  await render();
  await pointer(visible()[2], "pointerdown", 1, 80);
  await pointer(window, "pointermove", 1, 0);
  expect(actions.reorderTabs).toHaveBeenCalledExactlyOnceWith(tabs[2].id, tabs[0].id, "before");
  await act(async () => {
    window.dispatchEvent(type === "blur" ? new Event(type) : new PointerEvent(type, { pointerId: 1 }));
  });
  await pointer(window, "pointermove", 1, 600);
  expect(actions.reorderTabs).toHaveBeenCalledOnce();
});
