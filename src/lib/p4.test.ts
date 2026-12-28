import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { invoke } from "@tauri-apps/api/core";
import { activityApi } from "./activity";
import { isP4Missing, P4_MISSING, p4Api, relativeToRoot, subscribeP4Availability, syncSummary } from "./p4";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

const initialLanguage = i18n.language;
beforeEach(async () => { await i18n.changeLanguage("en"); });
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage(initialLanguage);
});

it("reports a missing p4 executable and clears the notice after a successful discovery", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(P4_MISSING);
  await expect(p4Api.open("/work/client")).rejects.toBe(P4_MISSING);
  // Discovery can fail before the banner mounts; its initial snapshot must retain it.
  expect(isP4Missing()).toBe(true);
  const missing: boolean[] = [];
  const unsubscribe = subscribeP4Availability(() => missing.push(isP4Missing()));
  vi.mocked(invoke).mockResolvedValueOnce({ pathP4: "/usr/bin/p4", active: "/usr/bin/p4" });
  await p4Api.executables();
  unsubscribe();
  expect(missing).toEqual([false]);
  expect(isP4Missing()).toBe(false);
});

it("keeps case-sensitive workspace boundaries and rejects parent traversal", () => {
  expect(relativeToRoot("/work/client", "/work/client/src/file.txt", false)).toBe("src/file.txt");
  expect(relativeToRoot("/work/client", "/work/Client/src/file.txt", false)).toBe("");
  expect(relativeToRoot("/work/client", "/work/client-other/file.txt", false)).toBe("");
  expect(relativeToRoot("/work/client", "/work/client/../outside.txt", false)).toBe("");
  expect(relativeToRoot("/work/client", "/work/client/a\\b.txt", false)).toBe("a\\b.txt");
  expect(relativeToRoot("C:\\work\\client", "c:/WORK/client/src/file.txt", true)).toBe("src/file.txt");
});

it("keeps original Windows child names across extended drive and UNC aliases", () => {
  const child = "Art/Texture\u0301.txt ";
  expect(relativeToRoot("D:\\Work", "\\\\?\\D:\\WORK\\Art\\Texture\u0301.txt ", true)).toBe(child);
  expect(relativeToRoot("\\\\?\\D:\\WORK\\", "d:/work/" + child, true)).toBe(child);
  expect(relativeToRoot("\\\\server\\share", "\\\\?\\UNC\\SERVER\\Share\\Art\\Texture\u0301.txt ", true)).toBe(child);
  expect(relativeToRoot("\\\\?\\UNC\\server\\share", "//SERVER/SHARE/" + child, true)).toBe(child);
  expect(relativeToRoot("D:\\Work", "\\\\?\\D:\\Work\\..\\outside", true)).toBe("");
  expect(relativeToRoot("D:\\Work", "\\\\?\\D:\\Workshop\\file.txt", true)).toBe("");
});

it("routes depot search cancellation to the reserved request on the same connection", async () => {
  const connection = {
    root: "C:\\work\\client", port: "ssl:perforce.example.com:1666", user: "alice", client: "dev-pc",
    charset: "utf8", stream: null, server: "",
  };
  const controller = new AbortController();
  const close = vi.fn(async () => {});
  const reserve = vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  vi.mocked(invoke).mockImplementationOnce(async () => { controller.abort(); });
  await expect(p4Api.searchDepot(connection, "first", controller.signal))
    .rejects.toMatchObject({ name: "AbortError" });
  const activityId = reserve.mock.calls[0][0];
  expect(invoke).toHaveBeenLastCalledWith("p4_search_depot", { connection, query: "first", activityId });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(activityId);
  await p4Api.searchDepot(connection, "next", new AbortController().signal);
  const replacement = reserve.mock.calls[1][0];
  expect(replacement).not.toBe(activityId);
  expect(invoke).toHaveBeenLastCalledWith("p4_search_depot", { connection, query: "next", activityId: replacement });
  expect(close).toHaveBeenCalledTimes(2);
});

describe("file history activities", () => {
  const connection = {
    root: "/work", port: "perforce.example.invalid:1666", user: "alice", client: "work",
    charset: "utf8", stream: null, server: "",
  };
  const path = "//depot/app.ts";
  const cursor = { depotPath: "//depot/before.ts", beforeRevision: 5 };
  const request = { user: "", client: "client", query: "term", before: 123, limit: 50, scanLimit: 500 };
  it.each([
    ["p4_submitted", { path: null, request }, (signal: AbortSignal) => p4Api.submitted(connection, null, request, signal)],
    ["p4_submitted", { path, request }, (signal: AbortSignal) => p4Api.submitted(connection, path, request, signal)],
    ["p4_describe", { changeId: "42" }, (signal: AbortSignal) => p4Api.describe(connection, "42", signal)],
    ["p4_filelog", { path, cursor }, (signal: AbortSignal) => p4Api.filelog(connection, path, cursor, signal)],
    ["p4_annotate", { depotPath: path, revision: "3", plain: true }, (signal: AbortSignal) => p4Api.annotate(connection, path, "3", signal, true)],
    ["p4_diff_blame", { source: { kind: "opened", path }, before: true }, (signal: AbortSignal) => p4Api.diffBlame(connection, { kind: "opened", path }, true, signal)],
    ["p4_annotate", { depotPath: path, revision: "3", plain: false }, (signal: AbortSignal) => p4Api.annotate(connection, path, "3", signal)],
    ["p4_revision_diff", { depotPath: path, rev: "3", ignoreWhitespace: true },
      (signal: AbortSignal) => p4Api.revisionDiff(connection, path, "3", true, signal)],
  ] as const)("cancels and releases only the reservation dispatched to %s", async (command, args, read) => {
    const controller = new AbortController();
    const close = vi.fn(async () => {});
    const reserve = vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
    const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
    vi.mocked(invoke).mockImplementationOnce(async () => { controller.abort(); });
    await expect(read(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    const activityId = reserve.mock.calls[0][0];
    expect(invoke).toHaveBeenLastCalledWith(command, { connection, ...args, activityId });
    expect(cancel).toHaveBeenCalledExactlyOnceWith(activityId);
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("syncSummary", () => {
  it("localizes the summary without changing how CLI output is counted", async () => {
    await i18n.changeLanguage("zh-CN");
    const summary = syncSummary("//depot/a.txt#2 - updating C:\\work\\a.txt");
    expect(summary).toContain("1");
    expect(summary).not.toMatch(/updated|file|p4\./i);
    expect(summary).not.toContain("//depot/");
  });
  it("counts updated, added, and deleted files", () => {
    const output = [
      "//depot/a.txt#2 - updating E:\\a.txt",
      "//depot/b.txt#3 - refreshing E:\\b.txt",
      "//depot/c.txt#1 - added as E:\\c.txt",
      "//depot/d.txt#4 - deleted as E:\\d.txt",
      "//depot/e.txt#1 - moved from E:\\old.txt",
      "//depot/f.txt#2 - replacing E:\\f.txt",
    ].join("\n");
    expect(syncSummary(output)).toBe("Updated 4 files, added 1 file, deleted 1 file.");
  });

  it("uses the singular when one file moved", () => {
    expect(syncSummary("//depot/a.txt#2 - updating E:\\a.txt")).toBe("Updated 1 file.");
  });

  it("says up to date when nothing was transferred", () => {
    expect(syncSummary("file(s) up-to-date.\n")).toBe("Up to date");
    expect(syncSummary("")).toBe("Up to date");
  });
});
