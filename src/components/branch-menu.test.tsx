// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { snapshot } from "@/state/snapshot-fixture";
import { BranchMenu } from "./branch-menu";
import { TooltipProvider } from "./ui/tooltip";

const actions = { ensureBranches: vi.fn(), checkoutBranch: vi.fn(), setOpenPanel: vi.fn() };
let data: ReturnType<typeof snapshot>;
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ ...actions, snapshot: data }) }));

let host: HTMLDivElement;
let root: Root;
const branch = (name: string, remote = false) => ({
  name, fullRef: `refs/${remote ? "remotes" : "heads"}/${name}`,
  isHead: !remote && name === "main", isRemote: remote, upstream: null,
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  data = snapshot();
  data.branches.local = [branch("main"), branch("review")];
  data.branches.remote = ["team/core/topic", "origin/HEAD", "origin/main"].map(name => branch(name, true));
  data.remotes = ["origin", "team/core"].map(name => ({ name, url: ".", pushUrl: null }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function show() {
  await act(async () => root.render(<TooltipProvider><BranchMenu repo={data.repo} /></TooltipProvider>));
}

async function key(element: Element, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const open = () => key(host.querySelector("button")!, "Enter");
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const filter = () => document.querySelector<HTMLInputElement>('input[placeholder="Filter branches"]')!;

async function search(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("leaves branches unread while closed and checks out a local full ref", async () => {
  const branches = data.branches;
  const read = vi.fn(() => branches);
  Object.defineProperty(data, "branches", { get: read });
  await show();
  expect(read).not.toHaveBeenCalled();
  expect(actions.ensureBranches).not.toHaveBeenCalled();
  await open();
  expect(read).toHaveBeenCalled();
  expect(actions.ensureBranches).toHaveBeenCalledOnce();
  const items = menuItems();
  expect(items.map(item => item.textContent)).toEqual(["main", "review", "origin", "team/core", "New branch"]);
  expect(items[0].getAttribute("aria-disabled")).toBe("true");
  await act(async () => items[1].click());
  expect(actions.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/heads/review");
});

it("checks out the filtered tracking ref and clears the query on close", async () => {
  await show();
  await open();
  await search(filter(), "  TOPIC  ");
  expect(menuItems().map(item => item.textContent)).toEqual(["team/core/topic", "New branch"]);
  await act(async () => menuItems()[0].click());
  expect(actions.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/remotes/team/core/topic");
  await open();
  expect(filter().value).toBe("");
  await act(async () => menuItems().at(-1)!.click());
  expect(actions.setOpenPanel).toHaveBeenCalledExactlyOnceWith("new-branch");
});

it("finds an offscreen branch by its short name and sends its full ref from the submenu", async () => {
  data.branches.remote = Array.from({ length: 1000 }, (_, i) => branch(`team/core/feature/${i}`, true));
  await show();
  await open();
  await key(menuItems().find(item => item.textContent === "team/core")!, "ArrowRight");
  const submenu = document.querySelectorAll<HTMLElement>('[role="menu"]')[1];
  expect(submenu).toBeDefined();
  expect(submenu.querySelectorAll("button").length).toBeLessThan(100);
  const viewport = submenu.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]")!;
  viewport.scrollTo = vi.fn();
  const input = submenu.querySelector("input")!;
  await search(input, "missing");
  expect(submenu.textContent).toContain("No matching branches");
  await search(input, " FEATURE/999 ");
  expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 0 });
  const match = submenu.querySelector("button")!;
  expect(match.textContent).toBe("feature/999");
  await act(async () => match.click());
  expect(actions.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/remotes/team/core/feature/999");
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("uses a short detached commit label and disables creation on an unborn branch", async () => {
  data.repo = { ...data.repo, currentBranch: null, headId: "123456789", isDetached: true };
  await show();
  expect(host.textContent).toBe("1234567");
  data.repo = { ...data.repo, currentBranch: "start", headId: null, isDetached: false };
  await show();
  expect(host.textContent).toBe("start");
  await open();
  expect(menuItems().at(-1)?.getAttribute("aria-disabled")).toBe("true");
});
