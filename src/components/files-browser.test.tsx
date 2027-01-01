// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { fillText, pressKey } from "@/test/input";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import type { StatusSnapshot } from "@/types/git";
import { defaultPrefs } from "@/lib/prefs";
import { useRepoChanged } from "@/state/use-repo-changed";
import { TooltipProvider } from "./ui/tooltip";
import { FilesBrowser } from "./files-browser";

const state = {
  snapshot: { repo: { path: "/project" }, status: { staged: [], unstaged: [] } as StatusSnapshot },
  prefs: { ...defaultPrefs, gitAvatarProvider: "builtin" },
  openInEditor: vi.fn(),
  fileFocus: null as { path: string; mode: "browse" | "history"; nonce: number } | null,
};
const activity = { beginActivity: () => "reading", endActivity: vi.fn() };
type Selector = (value: typeof state) => unknown;
vi.mock("@/state/git-context", () => ({
  useGitPick: () => state, useGitSelect: (select: Selector) => select(state),
}));
vi.mock("@/state/workspace-context", () => ({
  useWorkspacePick: () => state, useWorkspaceSelect: (select: Selector) => select(state),
}));
vi.mock("@/state/activity-context", () => ({ useActivityActions: () => activity }));
vi.mock("@/state/use-repo-changed", () => ({ useRepoChanged: vi.fn() }));

let host: HTMLElement;
let root: Root;
const render = () => act(async () => root.render(<TooltipProvider><FilesBrowser /></TooltipProvider>));
const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  state.fileFocus = null;
  state.snapshot.status = { staged: [], unstaged: [] };
  vi.spyOn(gitApi, "listDirectory").mockImplementation(async (_, path) => path
    ? [{ name: "note.txt", path: "src/note.txt", kind: "regular", dir: false, ignored: false }]
    : [{ name: "src", path: "src", kind: "regular", dir: true, ignored: false }]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function search(query: string) {
  const input = host.querySelector("input")!;
  await fillText(input, query);
  await act(async () => { await vi.advanceTimersByTimeAsync(220); });
}

it("leaves Escape to the input method until composition ends", async () => {
  vi.useFakeTimers();
  await render();
  const input = host.querySelector("input")!;
  await fillText(input, "draft");
  expect(await pressKey(input, "Escape", { isComposing: true })).toBe(false);
  expect(input.value).toBe("draft");
  expect(await pressKey(input, "Escape")).toBe(true);
  expect(input.value).toBe("");
});

it("refreshes an expanded directory in search results when its children change", async () => {
  vi.useFakeTimers();
  vi.spyOn(gitApi, "openFileSearch").mockResolvedValue({
    page: async () => ({ hits: [{ path: "src", dir: true, kind: "regular" }], cursor: "", resumed: false, truncated: false }),
    close: async () => {},
  });
  await render();
  await search("src");
  const folders = host.querySelectorAll<HTMLButtonElement>('[data-tree-path="src"]');
  expect(folders).toHaveLength(2);
  await act(async () => folders[1].click());
  expect(host.textContent).toContain("note.txt");
  vi.mocked(gitApi.listDirectory).mockResolvedValue([
    { name: "renamed.txt", path: "src/renamed.txt", kind: "regular", dir: false, ignored: false },
  ]);
  await act(async () => vi.mocked(useRepoChanged).mock.lastCall![1](["/project/src/note.txt", "/project/src/renamed.txt"]));
  await act(async () => { await vi.advanceTimersByTimeAsync(220); });
  expect(host.textContent).toContain("renamed.txt");
  expect(host.textContent).not.toContain("note.txt");
  await pressKey(host.querySelector("input")!, "Escape");
  expect(host.querySelector('[data-tree-path="src"]')?.getAttribute("aria-expanded")).toBe("false");
  await click('[data-tree-path="src"]');
  expect(host.textContent).toContain("renamed.txt");
  expect(gitApi.listDirectory).toHaveBeenCalledTimes(3);
});

it("keeps cached non-matches out of automatically expanded search ancestors", async () => {
  vi.useFakeTimers();
  const close = vi.fn(async () => {});
  vi.spyOn(gitApi, "openFileSearch").mockResolvedValue({
    page: async () => ({
      hits: [{ path: "src/found.txt", dir: false, kind: "regular" }],
      cursor: "", resumed: false, truncated: false,
    }),
    close,
  });
  await render();
  await click('[data-tree-path="src"]');
  expect(host.textContent).toContain("note.txt");
  await search("found");
  const found = host.querySelector('[data-tree-path="src/found.txt"]')!;
  const filtered = found.closest('[data-slot="scroll-area-viewport"]')!;
  expect(filtered.textContent).toContain("found.txt");
  expect(filtered.textContent).not.toContain("note.txt");
  await search("");
  expect(host.textContent).not.toContain("found.txt");
  expect(host.textContent).toContain("note.txt");
  expect(gitApi.listDirectory).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});

it("shows the LFS mark on unchanged files and gives changes priority in both views", async () => {
  const path = "scene.bin";
  vi.mocked(gitApi.listDirectory).mockResolvedValue([{ path, name: path, kind: "lfs", dir: false, ignored: false }]);
  vi.spyOn(gitApi, "openFilePreview").mockResolvedValue({ file: { binary: true, text: "" }, blame: null, close: () => undefined });
  await render();
  await click('[data-tree-path="scene.bin"]');
  expect(host.querySelectorAll('[role="img"][aria-label="Git LFS"]')).toHaveLength(2);
  state.snapshot.status = { staged: [], unstaged: [{ path, oldPath: null, staged: false, kind: "modified" }] };
  await render();
  expect(host.querySelectorAll('[role="img"][aria-label="Modified"]')).toHaveLength(2);
  expect(host.querySelector('[role="img"][aria-label="Git LFS"]')).toBeNull();
});

it("uses working changes before staged ones in the tree, search and file header", async () => {
  vi.useFakeTimers();
  const path = "src/note.txt";
  const staged = [{ path, oldPath: null, staged: true, kind: "added" }];
  state.snapshot.status = { staged, unstaged: [{ path, oldPath: null, staged: false, kind: "modified" }] };
  vi.spyOn(gitApi, "openFilePreview").mockResolvedValue({ file: { binary: true, text: "" }, blame: null, close: () => undefined });
  vi.spyOn(gitApi, "openFileSearch").mockResolvedValue({
    page: async () => ({ hits: [{ path, dir: false, kind: "regular" }], cursor: "", resumed: false, truncated: false }),
    close: async () => {},
  });
  await render();
  await click('[data-tree-path="src"]');
  await click('[data-tree-path="src/note.txt"]');
  expect(host.querySelectorAll('[role="img"][aria-label="Modified"]')).toHaveLength(2);
  await search("note");
  expect(host.querySelectorAll('[data-tree-path="src/note.txt"] [aria-label="Modified"]')).toHaveLength(2);
  state.snapshot.status = { staged, unstaged: [] };
  await render();
  expect(host.querySelectorAll('[role="img"][aria-label="Added"]')).toHaveLength(3);
  expect(gitApi.listDirectory).toHaveBeenCalledTimes(2);
});

it("opens a nested file, retries a failed preview and closes without collapsing its folder", async () => {
  const preview = vi.spyOn(gitApi, "openFilePreview")
    .mockRejectedValueOnce(new Error("File changed"))
    .mockResolvedValue({ file: { binary: true, text: "" }, blame: null, close: () => undefined });
  await render();
  expect(host.textContent).toContain("Select a file");
  await click('[data-tree-path="src"]');
  await click('[data-tree-path="src/note.txt"]');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("File changed");
  await click('[role="alert"] + button');
  expect(host.textContent).toContain("Binary file");
  expect(preview).toHaveBeenCalledTimes(2);
  await click('[aria-label="Open in editor"]');
  expect(state.openInEditor).toHaveBeenCalledWith("src/note.txt");
  await click('[aria-label="Close"]');
  expect(host.textContent).toContain("Select a file");
  expect(host.querySelector('[data-tree-path="src"]')?.getAttribute("aria-expanded")).toBe("true");
  await click('[data-tree-path="src"]');
  expect(host.querySelector('[data-tree-path="src/note.txt"]')).toBeNull();
});

it("opens the historical name from blame and keeps keyboard focus on the selected revision", async () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(360);
  const commit = {
    id: "older", shortId: "abc", authorName: "Lee", authorEmail: "lee@example.invalid",
    timestamp: 1_600_000_000, summary: "Before rename", body: "", parents: [], refs: [],
    onCurrentBranch: true, onTrackingBranch: false,
  };
  const page = vi.fn(async () => ({
    pinned: commit,
    commits: [{ ...commit, id: "recent", summary: "After rename", path: "src/note.txt" }],
  }));
  const close = vi.fn(async () => {});
  vi.spyOn(gitApi, "openFileHistory").mockResolvedValue({ page, close });
  vi.spyOn(gitApi, "openFilePreview").mockResolvedValue({
    file: { binary: false, text: "one\ntwo\nlocal" },
    blame: async () => [{
      commitId: "older", author: "Lee", time: commit.timestamp, start: 0, count: 2, path: "old.txt",
    }],
    close: () => undefined,
  });
  const diff = vi.spyOn(gitApi, "getCommitDiff").mockImplementation(async (_, id, path) => ({
    path, oldPath: null, binary: false, truncated: false,
    lines: [{ kind: "add", content: `content of ${id}`, oldLineno: null, newLineno: 1 }],
  }));
  state.fileFocus = { path: "src/note.txt", mode: "browse", nonce: 1 };
  await render();
  expect(host.textContent).toContain("Not committed");
  expect(host.querySelectorAll("[data-block] button")).toHaveLength(1);
  await click('[aria-label="Line authors"]');
  expect(host.querySelector("[data-block] button")).toBeNull();
  expect(host.textContent).toContain("local");
  await click('[aria-label="Line authors"]');
  expect(gitApi.openFilePreview).toHaveBeenCalledOnce();
  await click("[data-block] button");
  expect(page).toHaveBeenCalledWith(80, 0, "older");
  expect(diff).toHaveBeenCalledWith("/project", "older", "old.txt", false, expect.any(AbortSignal));
  expect(host.textContent).toContain("content of older");
  const selected = () => host.querySelector<HTMLButtonElement>('button[aria-pressed="true"][type="button"] span[title]')!.parentElement!;
  await act(async () => {
    selected().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(selected().textContent).toContain("After rename");
  expect(document.activeElement).toBe(selected());
  expect(diff).toHaveBeenLastCalledWith("/project", "recent", "src/note.txt", false, expect.any(AbortSignal));
  expect(diff.mock.calls[0][4].aborted).toBe(true);
  expect(diff.mock.lastCall![4].aborted).toBe(false);
  expect(host.textContent).toContain("content of recent");
  await click('[aria-label="Close"]');
  expect(close).toHaveBeenCalledOnce();
});
