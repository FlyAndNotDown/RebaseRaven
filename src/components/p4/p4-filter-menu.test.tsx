// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { P4FilterMenu, withCurrent } from "./p4-filter-menu";
import { P4StreamSelect } from "./p4-stream-select";

let host: HTMLDivElement;
let root: Root;
const onChange = vi.fn();
const onOpen = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function openMenu() {
  await act(async () => {
    host.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", bubbles: true, cancelable: true,
    }));
  });
}

function options() {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

async function filter(value: string) {
  const field = document.querySelector<HTMLInputElement>('[role="menu"] input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return options().map(item => item.textContent);
}

async function users(names: string[]) {
  await act(async () => root.render(
    <P4FilterMenu label="User" value="author" emptyLabel="All users"
      pinned={{ label: "Me", value: "author" }} options={withCurrent(names, "author")}
      onChange={onChange} onOpen={onOpen} />,
  ));
  await openMenu();
}

it("retains the exact spelling beyond the visible prefix of similar names", async () => {
  const prefix = Array.from({ length: 100 }, (_, i) => `member-${i}-branch`);
  await users([...prefix, "Branch", "BRANCH"]);
  const matches = await filter("  BRANCH ");
  expect(matches).toHaveLength(80);
  expect(matches).toContain("BRANCH");
  expect(matches.slice(0, 79)).toEqual(prefix.slice(0, 79));
  await act(async () => options().find(item => item.textContent === "BRANCH")!.click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith("BRANCH");
});

it("keeps pinned, custom and empty choices distinct and resets the query on reopen", async () => {
  await users(["author", "another"]);
  expect(await filter("")).toEqual(["All users", "Me", "another"]);
  expect(await filter("AUTHOR")).toEqual(["Me"]);
  expect(await filter("  Guest  ")).toEqual(["Use Guest"]);
  await act(async () => options()[0].click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith("Guest");
  await openMenu();
  expect(onOpen).toHaveBeenCalledTimes(2);
  expect(options().map(item => item.textContent)).toEqual(["All users", "Me", "another"]);
});

it("limits stream rows and refines the results across the entire list", async () => {
  const streams = Array.from({ length: 201 }, (_, i) => ({ path: `//sample/topic-${i}`, kind: "development" }));
  await act(async () => root.render(
    <P4StreamSelect streams={streams} label="Target" value="" onChange={onChange} />,
  ));
  await openMenu();
  expect(options()).toHaveLength(100);
  expect(document.body.textContent).toContain("Type to narrow the results.");
  expect(await filter(" TOPIC-200 ")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("Type to narrow the results.");
  await act(async () => options()[0].click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith("//sample/topic-200");
});
