// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { p4FileStatus } from "@/lib/p4";
import { FileStatusIcon } from "./file-status-icon";

const initialLanguage = i18n.language;
beforeEach(async () => { await i18n.changeLanguage("en"); });
afterEach(async () => { await i18n.changeLanguage(initialLanguage); });

function icon(status: string) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<FileStatusIcon status={status} />);
  const svg = host.querySelector("svg")!;
  return { label: svg.getAttribute("aria-label"), shape: svg.innerHTML, color: svg.getAttribute("class") };
}

it.each([
  ["added", "add"], ["deleted", "delete"], ["modified", "edit"],
  ["renamed", "integrate"], ["conflicted", "conflict"], ["untracked", "local"],
])("shares the %s symbol with Perforce %s while naming each state", (git, p4) => {
  const first = icon(git);
  const second = icon(p4);
  expect(first.label).toBeTruthy();
  expect(second.label).toBeTruthy();
  expect(first.label).not.toEqual(second.label);
  expect(first.shape).toEqual(second.shape);
  expect(first.color).toEqual(second.color);
});

it("reserves the lock for a reported lock and keeps conflicts ahead of edits", () => {
  const opened = icon(p4FileStatus({ status: "other", detail: "Opened by Pat" }));
  const locked = icon(p4FileStatus({ status: "other", detail: "//depot/file\nLocked by Pat" }));
  expect(opened.label).toBe("Opened by another user");
  expect(locked.label).toBe("Locked by another user");
  expect(locked.shape).not.toEqual(opened.shape);
  expect(p4FileStatus({ status: "other", detail: "Opened by Pat\nLocked by you" })).toBe("other");
  expect(icon(p4FileStatus({ status: "conflict", action: "edit" })).shape).toEqual(icon("conflicted").shape);
});

it("distinguishes an initial sync from an update without adding a second symbol", () => {
  const initial = icon(p4FileStatus({ status: "stale", detail: "//depot/file\nNot synced\nHead revision 4" }));
  const update = icon(p4FileStatus({ status: "stale", detail: "Not latest" }));
  expect(initial.label).toBe("Not synced");
  expect(update.label).toBe("Not latest");
  expect(initial.shape).toEqual(update.shape);
});

it("preserves the meaning of a shared symbol and falls back to an unlabelled file", () => {
  expect(icon("typechange").label).toBe("File type changed");
  expect(icon("typechange").shape).toEqual(icon("modified").shape);
  expect(icon("copied").shape).toEqual(icon("renamed").shape);
  expect(icon("copied").shape).not.toEqual(icon("conflicted").shape);
  expect(icon("unknown").label).toBeNull();
  expect(icon("constructor").shape).toEqual(icon("current").shape);
});
