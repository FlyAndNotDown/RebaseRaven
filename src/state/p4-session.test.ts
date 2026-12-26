import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyBinaryDiff } from "@/lib/git";
import type { P4Changelist, P4File } from "@/types/p4";
import { defaultChange, fileKey, finishPendingShelf, mergeOpenedFiles, pendingChangeDescription, refreshPendingSession, savePendingDescription, sameP4Connection, showP4OperationResult, shownFile, updateP4Session, usableP4Session, type P4Session } from "./p4-session";

function file(name: string): P4File {
  return {
    depotPath: `//depot/main/${name}`, localPath: `C:\\work\\client\\${name}`,
    action: "edit", rev: "3", shelved: false, binary: false, status: "edit", detail: "",
  };
}

function change(id = "42", description = "Saved description", files = [file("a.txt"), file("b.txt")]): P4Changelist {
  return { id, description, files, user: "alice", client: "dev-pc", status: "pending", time: 0, shelved: false };
}

function session(tabId = "p4:client-a"): P4Session {
  const pending = [change()];
  return {
    tabId,
    connection: { root: "C:\\work\\client", port: "ssl:perforce.example.com:1666", user: "alice", client: "dev-pc", charset: "utf8", stream: null, server: "" },
    pending, selectedChange: "42", selectedFile: "//depot/main/b.txt", selectedShelved: false,
    description: pending[0].description, diff: emptyBinaryDiff("b.txt"), diffFor: fileKey("42", "//depot/main/b.txt", false),
    submitted: [], submittedHasMore: true, selectedSubmitted: null, submittedDetail: null,
    submittedCursor: null, submittedUser: "", submittedClient: "", view: "pending",
  };
}

beforeEach(() => vi.stubGlobal("navigator", { userAgent: "Windows" }));
afterEach(() => vi.unstubAllGlobals());

describe("initial pending changelist selection", () => {
  it("prefers a nonempty default changelist even when another change comes first", () => {
    expect(defaultChange([change(), change("default")])).toBe("default");
    expect(defaultChange([change(), { ...change("default", "", []), shelved: true }])).toBe("default");
  });

  it("skips an empty default and other empty changelists for the first opened files", () => {
    expect(defaultChange([change("default", "", []), change("41", "Empty", []), change()])).toBe("42");
  });

  it("includes shelf-only changes and selects their shelved file", () => {
    const shelf = { ...change("43", "Shelved", [{ ...file("shelf.txt"), shelved: true }]), shelved: true };
    const pending = [change("default", "", []), shelf];
    const selected = pending.find((item) => item.id === defaultChange(pending));
    expect(selected?.id).toBe("43");
    expect(shownFile(selected?.files ?? [])).toEqual({ path: "//depot/main/shelf.txt", shelved: true });
    expect(defaultChange([change("default", "", []), { ...shelf, files: [] }])).toBe("43");
  });

  it("falls back to the empty default, first change, or default identifier", () => {
    expect(defaultChange([change("42", "Empty", []), change("default", "", [])])).toBe("default");
    expect(defaultChange([change("42", "Empty", []), change("43", "Empty", [])])).toBe("42");
    expect(defaultChange([])).toBe("default");
  });
});

describe("previewed Perforce operation results", () => {
  it("opens the affected pending target and its existing resolve workflow", () => {
    const target = { ...file("b.txt"), status: "conflict" };
    const current = { ...session(), pending: [change("42", "Saved description", [target])], view: "workspace" as const, description: "Unsaved description" };
    const next = showP4OperationResult(current, target.localPath, "42", 7);
    expect(next.view).toBe("pending");
    expect(next.selectedFile).toBe(target.depotPath);
    expect(next.resolveRequest).toEqual({ id: 7, change: "42", path: target.depotPath });
    expect(next.description).toBe("Unsaved description");
    expect(current.view).toBe("workspace");
  });

  it("does not auto-resolve an unrelated file when the target is clean or absent", () => {
    const unrelated = { ...file("a.txt"), status: "conflict" };
    const target = file("b.txt");
    const current = { ...session(), pending: [change("42", "Saved", [unrelated, target])] };
    expect(showP4OperationResult(current, target.localPath, "42", 8).resolveRequest).toBeNull();
    expect(showP4OperationResult(current, "C:\\work\\client\\missing.txt", "42", 9).resolveRequest).toBeNull();
    expect(showP4OperationResult(current, target.localPath, "43", 10).resolveRequest).toBeNull();
  });
});

describe("pending workspace refreshes", () => {
  it.each([
    ["a", "A", "b", "c"],
    ["c", "b", "a", "A"],
    ["\uE000", "😀", "Z", "z"],
  ])("merges refreshed files in stable path order starting with %s", (...names) => {
    const shelf = { ...file("A"), shelved: true };
    const original = [shelf, ...names.map(file)];
    const additions = [file("z"), file("A"), file("0")];
    const paths = new Set(additions.map(item => item.depotPath));
    const rows = additions.map(item => ({ change: "42", file: item }));
    const kept = original.filter(item => item.shelved || !paths.has(item.depotPath));
    const expected = [...kept, ...additions].sort((a, b) => {
      const left = a.depotPath.toLowerCase(), right = b.depotPath.toLowerCase();
      return left < right ? -1 : left > right ? 1 : 0;
    });
    const pending = [change("42", "", original)];
    const result = mergeOpenedFiles(pending, paths, rows)!;
    expect(result[0].files).toEqual(expected);
    expect(pending[0].files).toEqual([shelf, ...names.map(file)]);
  });

  it("requests a full refresh for ambiguous or shelved opened rows", () => {
    const row = { change: "42", file: file("a.txt") };
    const paths = new Set([row.file.depotPath]);
    expect(mergeOpenedFiles([change()], paths, [row, row])).toBeNull();
    expect(mergeOpenedFiles([change()], paths, [{ ...row, file: { ...row.file, shelved: true } }])).toBeNull();
    const moved = { ...row.file, action: "move/delete" };
    const unsorted = change("42", "", [file("z"), file("b"), moved]);
    expect(mergeOpenedFiles([unsorted], paths, [row])).toBeNull();
  });

  it("moves only the refreshed opened file and preserves its shelf and unrelated conflict", () => {
    const opened = file("note.txt");
    const shelved = { ...opened, shelved: true };
    const conflict = { ...file("other.txt"), status: "conflict" };
    const initial = [change("42", "", [opened, shelved]), change("43", "", [conflict]), change("44", "", [])];
    const paths = new Set([opened.depotPath]);
    const result = mergeOpenedFiles(initial, paths, [{ change: "43", file: opened }])!;
    expect(result[0].files).toEqual([shelved]);
    expect(result[1].files).toEqual([opened, conflict]);
    expect(result[2]).toBe(initial[2]);
    expect(mergeOpenedFiles(result, paths, [])?.[1].files).toEqual([conflict]);
    expect(mergeOpenedFiles(initial, paths, [{ change: "45", file: opened }])).toBeNull();
    expect(mergeOpenedFiles(initial, paths, [{ change: "43", file: { ...opened, action: "move/add" } }])).toBeNull();
  });
  it("preserves a user's valid empty selection when other changelists have content", () => {
    const empty = change("default", "", []);
    const current = { ...session(), pending: [empty, change()], selectedChange: "default", selectedFile: null, description: "", diff: null };
    expect(refreshPendingSession(current, [empty, change()]).selectedChange).toBe("default");
    const numbered = change("43", "Empty", []);
    const selected = { ...current, selectedChange: "43", pending: [numbered], description: "Empty" };
    expect(refreshPendingSession(selected, [change("default"), numbered]).selectedChange).toBe("43");
  });

  it("retains the selected shelf path when the default gains opened files", () => {
    const shelf = change("42", "Shelved", [{ ...file("b.txt"), shelved: true }]);
    const current = { ...session(), pending: [shelf], selectedShelved: true, description: "Shelved" };
    const refreshed = refreshPendingSession(current, [change("default"), shelf]);
    expect(refreshed.selectedChange).toBe("42");
    expect(refreshed.selectedFile).toBe("//depot/main/b.txt");
    expect(refreshed.selectedShelved).toBe(true);
    expect(refreshed.diff).toBe(current.diff);
  });

  it("revalidates a selected shelf file after refresh and ignores an older detail response", () => {
    const summary = { ...change("42", "Shelved", []), shelved: true };
    const oldRequest = { status: "loading" } as const;
    const current = { ...session(), pending: [summary], selectedShelved: true, pendingShelves: { "42": oldRequest } };
    const refreshed = refreshPendingSession(current, [summary]);
    expect(refreshed.selectedFile).toBe(current.selectedFile);
    const detail = { ...summary, files: [{ ...file("new.txt"), shelved: true }] };
    const ready = { status: "ready", detail } as const;
    expect(finishPendingShelf(refreshed, "42", oldRequest, ready)).toBe(refreshed);
    const request = { status: "loading" } as const;
    const next = finishPendingShelf({ ...refreshed, pendingShelves: { "42": request } }, "42", request, ready);
    expect(next.selectedFile).toBe(detail.files[0].depotPath);
    expect(next.diff).toBeNull();
    expect(next.selectedShelved).toBe(true);
  });

  it("retains an edited description and the latest file selection", () => {
    const current = { ...session(), description: "An unsaved description" };
    const refreshed = refreshPendingSession(current, [change("42", "A server-side edit")]);
    expect(refreshed.description).toBe("An unsaved description");
    expect(refreshed.selectedFile).toBe("//depot/main/b.txt");
    expect(refreshed.diff).toBe(current.diff);
    expect(refreshed.diffFor).toBe("");
  });

  it("updates an unedited description from the server", () => {
    expect(refreshPendingSession(session(), [change("42", "Updated description")]).description).toBe("Updated description");
  });

  it("does not restore an operation's preferred changelist after the user changes selection", () => {
    const current = { ...session(), selectedChange: "43", pending: [change(), change("43", "Another change")], description: "Another change" };
    const refreshed = refreshPendingSession(current, [change(), change("43", "Fresh description")], "42", "42");
    expect(refreshed.selectedChange).toBe("43");
    expect(refreshed.description).toBe("Fresh description");
  });

  it("does not move another changelist's draft to a replacement selection", () => {
    const current = { ...session(), description: "Draft for the old change" };
    const refreshed = refreshPendingSession(current, [change("43", "Different changelist", [file("c.txt")])]);
    expect(refreshed.selectedChange).toBe("43");
    expect(refreshed.description).toBe("Different changelist");
    expect(refreshed.selectedFile).toBe("//depot/main/c.txt");
    expect(refreshed.diff).toBeNull();
  });

  it("clears stale descriptions and file diffs when no changelists remain", () => {
    const refreshed = refreshPendingSession(session(), []);
    expect(refreshed.selectedChange).toBe("default");
    expect(refreshed.description).toBe("");
    expect(refreshed.selectedFile).toBeNull();
    expect(refreshed.diff).toBeNull();
  });
});

describe("saving a pending changelist description", () => {
  it("captures the target's description and reconciles selecting it while the save is running", () => {
    const started = { ...session(), pending: [change(), change("43", "Another description")] };
    const baseline = pendingChangeDescription(started, "43");
    expect(baseline).toBe("Another description");
    const selected = { ...started, selectedChange: "43", description: "Another description" };
    const saved = savePendingDescription(selected, "43", "Saved in the modal", baseline);
    expect(saved.description).toBe("Saved in the modal");
    expect(refreshPendingSession(saved, [change(), change("43", "Saved in the modal")]).description).toBe("Saved in the modal");
  });

  it("updates the modal target without replacing another changelist's draft", () => {
    const current = { ...session(), pending: [change(), change("43", "Another description")], selectedChange: "43", description: "Keep my draft" };
    const saved = savePendingDescription(current, "42", "Saved in the modal", "Saved description");
    expect(saved.pending.find((item) => item.id === "42")?.description).toBe("Saved in the modal");
    expect(saved.selectedChange).toBe("43");
    expect(saved.description).toBe("Keep my draft");
    expect(current.pending[0].description).toBe("Saved description");
  });

  it("reconciles the selected description so a later refresh cannot restore the old draft", () => {
    const current = { ...session(), description: "An older unsaved draft" };
    const saved = savePendingDescription(current, "42", "Saved in the modal", current.description);
    expect(saved.description).toBe("Saved in the modal");
    const refreshed = refreshPendingSession(saved, [change("42", "Saved in the modal")]);
    expect(refreshed.description).toBe("Saved in the modal");
  });

  it("preserves an edit made after the save started", () => {
    const current = { ...session(), description: "A newer unsaved draft" };
    const saved = savePendingDescription(current, "42", "Saved in the modal", "Saved description");
    expect(saved.pending[0].description).toBe("Saved in the modal");
    expect(saved.description).toBe("A newer unsaved draft");
    expect(refreshPendingSession(saved, [change("42", "Saved in the modal")]).description).toBe("A newer unsaved draft");
  });
});

describe("workspace request ownership", () => {
  it("does not expose a cached connection for actions while reconnecting or after failure", () => {
    const previous = { ...session(), description: "Keep the previous server's draft" };
    expect(usableP4Session(previous, previous.tabId, false, null)).toBe(previous);
    expect(usableP4Session(previous, previous.tabId, true, null)).toBeNull();
    expect(usableP4Session(previous, previous.tabId, false, "Connection failed")).toBeNull();
    expect(previous.description).toBe("Keep the previous server's draft");
    const reconnected = { ...previous, connection: { ...previous.connection, port: "ssl:other.example.com:1666" } };
    expect(usableP4Session(reconnected, previous.tabId, false, null)).toBe(reconnected);
  });

  it("distinguishes connections after reconnecting the same workspace root", () => {
    const connection = session().connection;
    expect(sameP4Connection(connection, { ...connection, root: "c:/work/client/" })).toBe(true);
    expect(sameP4Connection(connection, { ...connection, port: "ssl:other.example.com:1666" })).toBe(false);
    expect(sameP4Connection(connection, { ...connection, user: "bob" })).toBe(false);
    expect(sameP4Connection(connection, { ...connection, client: "build-pc" })).toBe(false);
  });

  it("applies a delayed result to its original workspace after switching tabs", async () => {
    const a = session("p4:client-a");
    const b = { ...session("p4:client-b"), description: "Keep this workspace's draft" };
    const sessions = new Map([[a.tabId, a], [b.tabId, b]]);
    let finish!: (pending: P4Changelist[]) => void;
    const request = new Promise<P4Changelist[]>((resolve) => { finish = resolve; });
    const refresh = request.then((pending) => updateP4Session(sessions, a.tabId, (latest) => refreshPendingSession(latest, pending)));

    const activeTab = b.tabId;
    updateP4Session(sessions, a.tabId, (latest) => ({ ...latest, description: "Typed while refreshing" }));
    finish([change("42", "Fresh server data")]);
    await refresh;

    expect(sessions.get(activeTab)).toBe(b);
    expect(sessions.get(a.tabId)?.pending[0].description).toBe("Fresh server data");
    expect(sessions.get(a.tabId)?.description).toBe("Typed while refreshing");
  });

  it("does not resurrect a session removed while a request was in flight", () => {
    const sessions = new Map<string, P4Session>();
    expect(updateP4Session(sessions, "p4:closed-client", () => session())).toBeNull();
    expect(sessions.size).toBe(0);
  });
});
