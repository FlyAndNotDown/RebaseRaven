// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { fillText } from "@/test/input";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiffExpandButton, DiffSearchBar, DiffSearchButton, DiffSearchScope } from "@/components/diff-search";
import { DiffCode } from "@/components/diff-code";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  setLanguagePreference("en");
  stubResizeObserver();
  vi.spyOn(HTMLElement.prototype,"getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async () => {await act(async () => root.unmount());container.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
function scope() {return <DiffSearchScope lines={["alpha Alpha", "omega"]}><DiffSearchButton /><DiffSearchBar /></DiffSearchScope>;}
async function key(target: EventTarget, key: string, options: KeyboardEventInit = {}) {
  const event=new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true,...options});
  await act(async () => {target.dispatchEvent(event);});return event;
}
async function query(text: string) {
  const input=document.querySelector("input")!;
  await fillText(input, text);
  return input;
}

it("restores the original diff and scroll offsets after dismissing search first", async () => {
  await act(async () => root.render(<TooltipProvider>
    <DiffSearchScope lines={["example"]}>
      <DiffExpandButton split /><DiffSearchBar /><div data-slot="scroll-area-viewport" />
    </DiffSearchScope>
  </TooltipProvider>));
  const button = container.querySelector<HTMLButtonElement>("[data-expand-diff]")!;
  const viewport = container.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  viewport.scrollTop = 460;
  viewport.scrollLeft = 20;
  await act(async () => button.click());
  viewport.scrollTop = 0;
  viewport.scrollLeft = 0;
  await key(button, "f", { ctrlKey: true });
  await key(container.querySelector("input")!, "Escape");
  expect(container.querySelector("[data-expanded-diff]")).not.toBeNull();
  await key(button, "Escape");
  expect(container.querySelector("[data-expanded-diff]")).toBeNull();
  expect(document.activeElement).toBe(button);
  expect([viewport.scrollTop, viewport.scrollLeft]).toEqual([460, 20]);
});

it("opens with Ctrl+F and Cmd+F, navigates with Enter, and closes before a dialog", async () => {
  await act(async () => root.render(<TooltipProvider>{scope()}</TooltipProvider>));
  expect((await key(document.body,"f",{ctrlKey:true})).defaultPrevented).toBe(true);
  const input=await query("alpha");expect(document.activeElement).toBe(input);
  expect(document.querySelector('[role="status"]')?.textContent).toBe("1 / 2");
  await key(input,"Enter");expect(document.querySelector('[role="status"]')?.textContent).toBe("2 / 2");
  await key(input,"Enter");expect(document.querySelector('[role="status"]')?.textContent).toBe("1 / 2");
  await key(input,"Enter",{shiftKey:true});expect(document.querySelector('[role="status"]')?.textContent).toBe("2 / 2");
  expect((await key(input,"Escape")).defaultPrevented).toBe(true);expect(document.querySelector('input')).toBeNull();
  await key(document.body,"f",{metaKey:true});expect(document.querySelector("input")?.value).toBe("alpha");
  await query("absent");expect(document.querySelector('[role="status"]')?.textContent).toBe("No matches");
});

it("reads visible code on the first query and reuses it for subsequent searches", async () => {
  const read = vi.fn(() => "alpha\rBeta");
  const diff = {
    path: "notes.txt", oldPath: null, binary: false, truncated: false,
    lines: [
      { kind: "hunk", content: "@@ -1 +1 @@ alphaBeta", oldLineno: null, newLineno: null },
      { kind: "context", get content() { return read(); }, oldLineno: 1, newLineno: 1 },
    ],
  };
  await act(async () => root.render(<TooltipProvider>
    <DiffSearchScope lines={diff}><DiffSearchBar /></DiffSearchScope>
  </TooltipProvider>));
  read.mockClear();
  await key(document.body, "f", { ctrlKey: true });
  expect(read).not.toHaveBeenCalled();
  await query("alpha");
  expect(read).toHaveBeenCalledOnce();
  await query("alphaBeta");
  expect(document.querySelector('[role="status"]')?.textContent).toBe("1 / 1");
  expect(read).toHaveBeenCalledOnce();
  await query("absent");
  expect(document.querySelector('[role="status"]')?.textContent).toBe("No matches");
  expect(read).toHaveBeenCalledOnce();
});

it("routes find to the foremost dialog and leaves unrelated dialogs alone", async () => {
  await act(async () => root.render(<TooltipProvider>{scope()}<div role="dialog">{scope()}</div></TooltipProvider>));
  await key(document.body,"f",{ctrlKey:true});
  expect(document.querySelectorAll("input")).toHaveLength(1);
  expect(document.querySelector('[role="dialog"] input')).not.toBeNull();
  await act(async () => root.render(<TooltipProvider>{scope()}<div role="dialog"><input aria-label="Other field" /></div></TooltipProvider>));
  expect((await key(document.body,"f",{ctrlKey:true})).defaultPrevented).toBe(false);
  expect(document.querySelector('[role="search"]')).toBeNull();
});

it("releases the viewport after locating a virtual row and can revisit a single match", async () => {
  const lines = Array.from({length: 300}, (_, index) => ({
    kind: "context", content: index === 180 ? "needle" : "context", oldLineno: index + 1, newLineno: index + 1,
  }));
  const diff = {path: "notes.txt", oldPath: null, binary: false, truncated: false, lines};
  const render = () => act(async () => root.render(<TooltipProvider>
    <DiffSearchScope lines={lines.map(line => line.content)}><DiffSearchBar /><DiffCode diff={diff} /></DiffSearchScope>
  </TooltipProvider>));
  const align = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {configurable: true, value: align});
  try {
    await render();
    const viewport = container.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    Object.defineProperty(viewport, "clientHeight", {value: 160});
    function scroll(top: number) {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event("scroll"));
    }
    const jump = vi.fn(({top}: ScrollToOptions) => scroll(top!));
    Object.assign(viewport, {scrollTo: jump});
    await key(document.body, "f", {ctrlKey: true});
    const input = await query("needle");
    expect(jump).toHaveBeenCalledTimes(1);
    expect(align).toHaveBeenCalledTimes(1);
    expect(viewport.scrollTop).toBeGreaterThan(0);

    await act(async () => scroll(0));
    await render();
    expect(viewport.scrollTop).toBe(0);
    expect(jump).toHaveBeenCalledTimes(1);
    expect(viewport.querySelector("mark")).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe("1 / 1");

    await key(input, "Enter");
    expect(jump).toHaveBeenCalledTimes(2);
    expect(align).toHaveBeenCalledTimes(2);
    expect(viewport.querySelector("mark")?.textContent).toBe("needle");
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("moves the active highlight between split rows and clears it when the search changes", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const lines = ["first match", "next match"].map((content, index) => ({
    kind: "context", content, oldLineno: index + 1, newLineno: index + 1,
  }));
  const diff = { path: "notes.txt", oldPath: null, binary: false, truncated: false, lines };
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  const align = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: align });
  try {
    await act(async () => root.render(<TooltipProvider>
      <DiffSearchScope lines={diff}><DiffSearchBar /><DiffCode diff={diff} split /></DiffSearchScope>
    </TooltipProvider>));
    await key(document.body, "f", { ctrlKey: true });
    const input = await query("match");
    const active = () => align.mock.contexts.at(-1) as HTMLElement;
    const row = (index: number) => container.querySelectorAll("[data-split-row]")[index];
    expect(row(0).contains(active())).toBe(true);
    const activeStyle = active().className;
    expect(row(1).querySelector("mark")?.className).not.toBe(activeStyle);
    await key(input, "Enter");
    expect(row(1).contains(active())).toBe(true);
    for (const mark of row(1).querySelectorAll("mark")) expect(mark.className).toBe(activeStyle);
    for (const mark of row(0).querySelectorAll("mark")) expect(mark.className).not.toBe(activeStyle);
    await query("next");
    expect(row(0).querySelector("mark")).toBeNull();
    expect([...row(1).querySelectorAll("mark")].map(mark => mark.textContent)).toEqual(["next", "next"]);
    await key(input, "Escape");
    expect(container.querySelector("mark")).toBeNull();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("reuses measured columns and wraps the wider side of an offscreen pair after resize", async () => {
  const listeners: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      if (target.getAttribute("data-slot") === "scroll-area-viewport") {
        listeners.push(() => this.callback([], this));
      }
    }
    unobserve() {}
    disconnect() {}
  });
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const read = vi.fn(() => "\u6587".repeat(70));
  const lines = Array.from({ length: 200 }, (_, index) => ({
    kind: index === 110 ? "delete" : index === 111 ? "add" : "context",
    get content() { return index === 111 ? read() : index === 151 ? "destination" : "short"; },
    oldLineno: index === 111 ? null : index + 1, newLineno: index === 110 ? null : index + 1,
  }));
  const diff = { path: "notes.txt", oldPath: null, binary: false, truncated: false, lines };
  await act(async () => root.render(<TooltipProvider>
    <DiffSearchScope lines={diff}><DiffSearchBar /><DiffCode diff={diff} split /></DiffSearchScope>
  </TooltipProvider>));
  const viewport = container.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  const scrollTo = vi.fn();
  Object.assign(viewport, { scrollTo });
  Object.defineProperty(viewport, "clientHeight", { value: 160 });
  let width = 816;
  Object.defineProperty(viewport, "clientWidth", { get: () => width });
  read.mockClear();
  await act(async () => listeners.forEach(resize => resize()));
  expect(read).not.toHaveBeenCalled();
  await key(document.body, "f", { ctrlKey: true });
  const input = await query("destination");
  // The 140-column line wraps to three rows at 47 columns per side.
  expect(scrollTo).toHaveBeenLastCalledWith({ top: (149 + 3) * 20 - 80 });
  width = 1600;
  read.mockClear();
  await act(async () => listeners.forEach(resize => resize()));
  await key(input, "Enter");
  expect(read).not.toHaveBeenCalled();
  expect(scrollTo).toHaveBeenLastCalledWith({ top: (149 + 2) * 20 - 80 });
  expect(canvas).toHaveBeenCalledOnce();
});

it("uses the rendered height of wrapped split rows when jumping to a distant match", async () => {
  const observers = new Map<Element, (height: number) => void>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      observers.set(target, height => this.callback([{
        target, contentRect: new DOMRect(0, 0, 500, height),
        borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
      }], this));
    }
    unobserve(node: Element) { observers.delete(node); }
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const lines = Array.from({ length: 200 }, (_, index) => ({
    kind: index === 50 || index === 90 ? "add" : "context", content: index === 150 ? "destination" : "sample", oldLineno: index + 1, newLineno: index + 1,
  }));
  const diff = { path: "notes.txt", oldPath: null, binary: false, truncated: false, lines };
  await act(async () => root.render(<TooltipProvider>
    <DiffSearchScope lines={diff}><DiffSearchBar /><DiffCode diff={diff} split /></DiffSearchScope>
  </TooltipProvider>));
  const viewport = container.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  Object.defineProperty(viewport, "clientHeight", { value: 160 });
  const jump = vi.fn();
  Object.assign(viewport, { scrollTo: jump });
  const first = viewport.querySelector<HTMLElement>("[data-split-row]")!;
  expect(first.style.height).toBe("");
  const resize = observers.get(first)!;
  await key(document.body, "F7");
  expect(jump).toHaveBeenCalledOnce();
  await act(async () => resize(60));
  expect(jump).toHaveBeenCalledOnce();
  await key(document.body, "f", { ctrlKey: true });
  await query("destination");
  expect(jump).toHaveBeenCalledWith({ top: 60 + 149 * 20 - 80 });
  jump.mockClear();
  await act(async () => resize(80));
  expect(jump).not.toHaveBeenCalled();
  await act(async () => root.render(<TooltipProvider>
    <DiffSearchScope lines={diff}><DiffSearchBar /><DiffCode diff={diff} /></DiffSearchScope>
  </TooltipProvider>));
  expect(jump).toHaveBeenCalledExactlyOnceWith({ top: 150 * 20 - 80 });
  await key(document.body, "F7");
  expect(jump).toHaveBeenLastCalledWith({ top: 90 * 20 - 160 / 3 });
});

it("ignores retained inactive workspaces even when they still have layout rectangles", async () => {
  await act(async () => root.render(<TooltipProvider><div data-active>{scope()}</div><div inert aria-hidden="true" style={{opacity:0}}>{scope()}</div></TooltipProvider>));
  await key(document.body,"f",{ctrlKey:true});
  expect(document.querySelector('[data-active] input')).not.toBeNull();
  expect(document.querySelector('[inert] input')).toBeNull();
});

it("closes search before Radix dismisses the containing dialog", async () => {
  const change=vi.fn();
  await act(async () => root.render(<TooltipProvider><Dialog open onOpenChange={change}><DialogContent><DialogTitle>Compare revisions</DialogTitle>{scope()}</DialogContent></Dialog></TooltipProvider>));
  await key(document.body,"f",{ctrlKey:true}); const input=await query("alpha");
  expect((await key(input,"Escape")).defaultPrevented).toBe(true);
  expect(document.querySelector('[role="search"]')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull(); expect(change).not.toHaveBeenCalled();
  await key(document.querySelector('[role="dialog"]')!,"Escape"); expect(change).toHaveBeenCalledWith(false);
});

it("leaves Escape to a file filter or an open menu without dismissing diff search", async () => {
  await act(async () => root.render(<TooltipProvider>
    <input aria-label="Filter files" />
    <div role="listbox" aria-label="Changed files" />
    {scope()}
    <div role="menu"><button role="menuitem">Copy</button></div>
  </TooltipProvider>));
  await key(container.querySelector('[role="listbox"]')!, "f", { ctrlKey: true });
  const search = container.querySelector('[role="search"] input')!;
  for (const target of container.querySelectorAll('[aria-label="Filter files"], [role="menuitem"]')) {
    expect((await key(target, "Escape")).defaultPrevented).toBe(false);
    expect(search.isConnected).toBe(true);
  }
  await key(search, "Escape");
  expect(search.isConnected).toBe(false);
});

it("does not offer a dead find button while a diff cannot be searched", async () => {
  await act(async () => root.render(<TooltipProvider>
    <DiffSearchScope lines={[]} enabled={false}><DiffSearchButton /><DiffSearchBar /></DiffSearchScope>
  </TooltipProvider>));
  expect(container.querySelector("button")).toBeNull();
  expect((await key(document.body, "f", { ctrlKey: true })).defaultPrevented).toBe(false);
});

it("can wrap to the last match on a dense line without mounting every mark", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const content = "ab ".repeat(2000);
  const diff = { path: "dense.txt", oldPath: null, binary: false, truncated: false,
    lines: [{ kind: "add", content, oldLineno: null, newLineno: 1 }] };
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  try {
    await act(async () => root.render(<TooltipProvider><DiffSearchScope lines={diff}>
      <DiffSearchBar /><DiffCode diff={diff} />
    </DiffSearchScope></TooltipProvider>));
    await key(document.body, "f", { ctrlKey: true });
    const input = await query("ab");
    expect(container.querySelectorAll("mark").length).toBeLessThan(200);
    await key(input, "Enter", { shiftKey: true });
    expect(container.querySelector('[role="status"]')?.textContent).toBe("2000 / 2000");
    expect(container.querySelector('[data-search-match="1999"]')?.textContent).toBe("ab");
    expect(container.querySelector("pre")?.textContent).toContain(content);
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});
