// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { fillText, pressKey } from "@/test/input";
import { deferred } from "@/test/deferred";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { P4TreeCacheProvider } from "./p4-tree-cache";
import { P4Files } from "./p4-files";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import type { P4DirEntry, P4EntryStatus, P4FileSearch } from "@/types/p4";
import { analyticsP4FilesMode } from "@/state/analytics-screen";
import * as notices from "@/lib/p4-output-notice";

const actions = vi.hoisted(() => ({
  connection: { root: "/workspace", port: "server:1666", user: "alice", client: "client", stream: "" },
  epoch: 0,
  listDir: vi.fn(),
  listDepot: vi.fn(),
  locate: vi.fn(),
  status: vi.fn(),
  search: vi.fn(),
  depotSearch: vi.fn(),
  closeSearch: vi.fn(),
  reconcile: vi.fn(),
  openClean: vi.fn(),
  sync: vi.fn(),
  fileAction: vi.fn(),
  openIntegration: vi.fn(),
}));
vi.mock("@/state/p4-context", () => ({
  useP4Pick: () => ({ ...actions, filesEpoch: actions.epoch, busy: false }),
}));
vi.mock("@/lib/p4", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/p4")>(),
  p4Api: {
    locate: actions.locate,
    searchDepot: actions.depotSearch,
    listingStatus: actions.status,
    openWorkspaceSearch: async () => ({ page: actions.search, close: actions.closeSearch }),
  },
}));
vi.mock("./p4-move-dialog", () => ({
  P4MoveDialog: ({ onMoved, onClose }: { onMoved: (path: string) => void; onClose: () => void }) =>
    <button data-move onClick={() => { onMoved("cache/child.txt"); onClose(); }}>Confirm move</button>,
}));
vi.mock("@/components/p4/p4-file-history",()=>({P4FileHistory:({path}:{path:string})=><div data-file-history={path}/> }));
vi.mock("@/components/p4/p4-file-view",()=>({P4FileView:({path}:{path:string})=><div data-file-view={path}/> }));
vi.mock("@/components/p4/p4-directory-history",()=>({P4DirectoryHistory:({path}:{path:string})=><div data-directory-history={path}/> }));
vi.mock("@/components/ui/resizable",()=>({ResizablePanelGroup:({children}:{children:ReactNode})=><div>{children}</div>,ResizablePanel:({children}:{children:ReactNode})=><div>{children}</div>,ResizableHandle:()=>null}));
let root:Root,container:HTMLDivElement,sequence=0;
function entry(name:string,dir=false,ignored=false):P4DirEntry {return {name:name.split("/").at(-1)!,path:`/workspace/${name}`,dir,ignored,status:"",detail:""};}
function rows(path:string) {return [...container.querySelectorAll<HTMLButtonElement>('button[data-tree-path]')].filter(row=>row.dataset.treePath===path);}
async function render(visible = true) {await act(async()=>root.render(<TooltipProvider><P4TreeCacheProvider>{visible && <P4Files/>}</P4TreeCacheProvider></TooltipProvider>));}
beforeEach(()=>{
  stubResizeObserver();
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});setLanguagePreference("en");vi.resetAllMocks();actions.epoch=0;actions.connection={...actions.connection,root:"/workspace",client:`client-${++sequence}`};
  actions.listDir.mockImplementation(async (relative:string)=>relative ? [entry(`${relative}/child.txt`)] : [entry("cache",true,true),entry("output.tmp",false,true)]);actions.status.mockResolvedValue([]);
  actions.listDepot.mockResolvedValue([]);
  actions.closeSearch.mockResolvedValue(undefined);
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async()=>{await act(async()=>root.unmount());container.remove();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});

it("reports the selected file-tree mode and clears it when leaving the files view",async()=>{
  await render();expect(analyticsP4FilesMode()).toBe("workspace");
  const depot=[...container.querySelectorAll<HTMLButtonElement>("button")].find(button=>button.textContent?.trim()==="Depot")!;
  await act(async()=>depot.click());expect(depot.getAttribute("aria-pressed")).toBe("true");
  expect(analyticsP4FilesMode()).toBe("depot");
  await act(async()=>root.render(null));expect(analyticsP4FilesMode()).toBe("workspace");
  await render();expect(analyticsP4FilesMode()).toBe("workspace");
});

async function openMenu(path = "/workspace/cache") {
  await act(async () => rows(path)[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })));
}

function item(label: string) {
  const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === label);
  expect(found, 'Missing menu item ' + label).toBeDefined();
  return found!;
}

async function showIn(path: string, target: "Depot" | "Workspace") {
  await openMenu(path);
  await pressKey(item("Show in"), "ArrowRight");
  await act(async () => item(target).click());
}

function depotEntry(path: string, dir = false): P4DirEntry {
  return { ...entry(path, dir), path };
}

it.each(["Windows", "Linux"])("reveals the exact depot path and status on %s", async platform => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(platform);
  const depot = "//depot/output.tmp";
  const other = "//depot/OUTPUT.tmp";
  actions.locate.mockResolvedValue({ local: "/workspace/output.tmp", depot });
  actions.listDepot.mockImplementation(async (path: string) => path
    ? [depotEntry(other), depotEntry(depot)]
    : [depotEntry("//depot", true)]);
  actions.status.mockImplementation(async (_: unknown, path: string) => path === "//depot" ? [
    { path: other, status: "edit", detail: "Opened for edit" },
    { path: depot, status: "add", detail: "Opened for add" },
  ] : []);
  await render();
  await showIn("/workspace/output.tmp", "Depot");
  expect(container.querySelector("[data-file-view]")?.getAttribute("data-file-view")).toBe(depot);
  expect(rows(other)[0].querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Checked out for edit");
  expect(rows(depot)[0].querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Marked for add");
  expect(container.querySelectorAll('[role="img"][aria-label="Marked for add"]')).toHaveLength(2);
});

it("updates the selected file when Perforce reports a lock after the directory names", async () => {
  const status = deferred<P4EntryStatus[]>();
  actions.status.mockReturnValue(status.promise);
  await render();
  const path = "/workspace/output.tmp";
  await act(async () => rows(path)[0].click());
  expect(rows(path)[0].querySelector('[role="img"]')).toBeNull();
  await act(async () => status.resolve([{ path, status: "other", detail: "//depot/output.tmp\nLocked by Pat" }]));
  expect(container.querySelectorAll('[aria-label="Locked by another user"]')).toHaveLength(2);
});

it("does not mistake a literal backslash in a POSIX file name for a parent folder", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Linux");
  const depot = "//file.txt";
  actions.locate.mockResolvedValue({ local: "/workspace/src/file.txt", depot });
  actions.listDepot.mockResolvedValue([depotEntry(depot)]);
  actions.listDir.mockImplementation(async (path: string) => path
    ? [entry("src/file.txt")] : [entry("src\\file.txt"), entry("src", true)]);
  await openDepot();
  await showIn(depot, "Workspace");
  expect(rows("/workspace/src/file.txt")).toHaveLength(1);
  expect(container.querySelector("[data-file-view]")?.getAttribute("data-file-view")).toBe("/workspace/src/file.txt");
});

it("matches Windows workspace aliases while keeping the actual row spelling", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
  actions.connection = { ...actions.connection, root: "D:\\Work" };
  const depot = "//file.txt";
  const local = "D:\\Work\\Notes.txt";
  actions.locate.mockResolvedValue({ local: "\\\\?\\D:\\WORK\\notes.txt", depot });
  actions.listDepot.mockResolvedValue([depotEntry(depot)]);
  actions.listDir.mockResolvedValue([{ ...entry("Notes.txt"), path: local }]);
  await openDepot();
  await showIn(depot, "Workspace");
  expect(container.querySelector("[data-file-view]")?.getAttribute("data-file-view")).toBe(local);
});

it("stops reading deeper folders after selection supersedes a pending reveal", async () => {
  const folder = deferred<P4DirEntry[]>();
  actions.locate.mockResolvedValueOnce({ local: "/workspace/output.tmp", depot: "//depot/src/output.tmp" });
  actions.listDepot.mockImplementation((path: string) => {
    if (!path) return Promise.resolve([depotEntry("//depot", true), depotEntry("//other", true)]);
    if (path === "//depot") return folder.promise;
    return Promise.resolve([depotEntry("//depot/src/output.tmp")]);
  });
  await render();
  await showIn("/workspace/output.tmp", "Depot");
  expect(actions.listDepot).toHaveBeenCalledWith("//depot");
  await act(async () => rows("//other")[0].click());
  await act(async () => folder.resolve([depotEntry("//depot/src", true)]));
  expect(actions.listDepot).not.toHaveBeenCalledWith("//depot/src");
  expect(container.querySelector("[data-directory-history]")?.getAttribute("data-directory-history")).toBe("//other");
});

it("keeps a newer selection when an older location request finishes", async () => {
  const located = deferred<{local: string; depot: string}>();
  actions.locate.mockReturnValueOnce(located.promise);
  await render();
  await showIn("/workspace/cache", "Depot");
  expect(actions.locate).toHaveBeenCalledExactlyOnceWith(actions.connection, "/workspace/cache");
  await act(async () => rows("/workspace/output.tmp")[0].click());
  await act(async () => located.resolve({local: "/workspace/cache", depot: "//depot/cache"}));
  expect(container.querySelector("[data-file-view]")?.getAttribute("data-file-view")).toBe("/workspace/output.tmp");
  expect(actions.listDepot).not.toHaveBeenCalled();
});

it("uses the last requested location when lookups return out of order", async () => {
  const first = deferred<{local: string; depot: string}>();
  actions.locate.mockReturnValueOnce(first.promise).mockResolvedValueOnce({
    local: "/workspace/output.tmp", depot: "//depot/output.tmp",
  });
  await render();
  await showIn("/workspace/cache", "Depot");
  await showIn("/workspace/output.tmp", "Depot");
  await act(async () => first.resolve({local: "/workspace/cache", depot: "//depot/cache"}));
  expect(container.querySelector("[data-file-view]")?.getAttribute("data-file-view")).toBe("//depot/output.tmp");
});

it("does not clear a new filter when a pending location resolves", async () => {
  const located = deferred<{local: string; depot: string}>();
  actions.locate.mockReturnValueOnce(located.promise);
  await render();
  await showIn("/workspace/output.tmp", "Depot");
  const filter = container.querySelector<HTMLInputElement>("input")!;
  await fillText(filter, "other");
  await act(async () => located.resolve({local: "/workspace/output.tmp", depot: "//depot/output.tmp"}));
  expect(filter.value).toBe("other");
  expect(actions.listDepot).not.toHaveBeenCalled();
});

it("reports only current location errors and ignores a failure after leaving the tree", async () => {
  const notify = vi.spyOn(notices, "notifyP4Error").mockImplementation(() => {});
  const pending = deferred<never>();
  actions.locate.mockRejectedValueOnce(new Error("Lookup failed")).mockReturnValueOnce(pending.promise);
  await render();
  await showIn("/workspace/cache", "Depot");
  expect(notify).toHaveBeenCalledExactlyOnceWith("Lookup failed");
  await showIn("/workspace/output.tmp", "Depot");
  await render(false);
  await act(async () => pending.reject(new Error("Late error")));
  expect(notify).toHaveBeenCalledTimes(1);
});

it.each([
  ["/work", "/work/a\\b", "/work/a\\b/..."],
  ["/work", "/work/folder\\", "/work/folder\\/..."],
  ["C:\\work", "C:\\work\\folder", "C:\\work\\folder\\..."],
  ["C:/work", "C:/work/folder/", "C:/work/folder/..."],
])("keeps directory actions scoped to the selected folder in %s at %s", async (rootPath, path, expected) => {
  actions.connection = { ...actions.connection, root: rootPath };
  actions.listDir.mockResolvedValue([{ ...entry("folder", true), path }]);
  await render();
  await openMenu(path);
  await act(async () => item("Get latest").click());
  expect(actions.sync).toHaveBeenCalledExactlyOnceWith([expected]);
  await openMenu(path);
  await act(async () => item("Check out").click());
  expect(actions.fileAction).toHaveBeenCalledExactlyOnceWith("edit", [expected]);
});

it("does not widen a directory integration to the full client when its path cannot be mapped", async () => {
  actions.listDir.mockResolvedValue([{ ...entry("other", true), path: "/workspace-other/other" }]);
  await render();
  await openMenu("/workspace-other/other");
  await act(async () => item("Merge / Integrate").click());
  expect(actions.openIntegration).not.toHaveBeenCalled();
});

it("uses separate client and depot scopes for directory integration", async () => {
  await render();
  await openMenu();
  await act(async () => item("Merge / Integrate").click());
  expect(actions.openIntegration).toHaveBeenCalledWith({ target: "//" + actions.connection.client + "/cache/..." });
  await openMenu("/workspace");
  await act(async () => item("Merge / Integrate").click());
  expect(actions.openIntegration).toHaveBeenCalledWith({ target: "//" + actions.connection.client + "/..." });
  actions.listDepot.mockResolvedValue([depotEntry("//depot", true)]);
  await openDepot();
  await openMenu("//depot");
  await act(async () => item("Merge / Integrate").click());
  expect(actions.openIntegration).toHaveBeenCalledWith({ source: "//depot/..." });
});

it("scopes directory reconciliation and cleanup to the right-clicked folder", async () => {
  await render();
  await openMenu();
  await act(async () => item("Reconcile").click());
  expect(actions.reconcile).toHaveBeenCalledExactlyOnceWith("/workspace/cache");
  await openMenu();
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("Clean workspace");
  await act(async () => item("Clean").click());
  expect(actions.openClean).toHaveBeenCalledExactlyOnceWith("/workspace/cache");
  await act(async () => rows("/workspace/output.tmp")[0].dispatchEvent(new MouseEvent("contextmenu", {bubbles:true,button:2})));
  const labels = [...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim());
  expect(labels).not.toContain("Reconcile");
  expect(labels).not.toContain("Clean");
});

it("lets versioned status override ignore rules while keeping local files muted",async()=>{
  actions.listDir.mockResolvedValue([entry("cache",true,true),entry("output.tmp",false,true),entry("local.tmp",false,true)]);
  let finish!:(statuses:P4EntryStatus[])=>void;actions.status.mockReturnValue(new Promise<P4EntryStatus[]>(resolve=>{finish=resolve;}));
  await render();expect(rows("/workspace/output.tmp")[0].classList.contains("text-muted-foreground")).toBe(true);
  await act(async()=>finish([{path:"/workspace/output.tmp",status:"current",detail:"Up to date"}]));
  expect(rows("/workspace/output.tmp")[0].classList.contains("text-muted-foreground")).toBe(false);
  expect(rows("/workspace/local.tmp")[0].classList.contains("text-muted-foreground")).toBe(true);
  expect(rows("/workspace/cache")[0].classList.contains("text-muted-foreground")).toBe(true);
});

it("keeps known versioned styling during refresh and reapplies rules after a file becomes local",async()=>{
  actions.listDir.mockResolvedValue([entry("tracked.tmp",false,true),entry("added.tmp",false,true)]);
  actions.status.mockResolvedValue([{path:"/workspace/tracked.tmp",status:"current",detail:"Up to date"},{path:"/workspace/added.tmp",status:"add",detail:"Marked for add"}]);
  await render();
  let finish!:(statuses:P4EntryStatus[])=>void;
  actions.status.mockReturnValue(new Promise<P4EntryStatus[]>(resolve=>{finish=resolve;}));
  actions.epoch+=1;await render();
  expect(rows("/workspace/tracked.tmp")[0].classList.contains("text-muted-foreground")).toBe(false);
  expect(rows("/workspace/added.tmp")[0].classList.contains("text-muted-foreground")).toBe(false);
  await act(async()=>finish([{path:"/workspace/tracked.tmp",status:"current",detail:"Up to date"}]));
  expect(rows("/workspace/tracked.tmp")[0].classList.contains("text-muted-foreground")).toBe(false);
  expect(rows("/workspace/added.tmp")[0].classList.contains("text-muted-foreground")).toBe(true);
});

it.each([false,true])("keeps containers of versioned files visible (Windows: %s)",async(windows)=>{
  if(windows){vi.spyOn(navigator,"userAgent","get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");actions.connection={...actions.connection,root:"C:\\workspace"};}
  const path=(relative:string)=>windows ? `C:\\workspace\\${relative.replace(/\//g,"\\")}` : `/workspace/${relative}`;
  const item=(relative:string,dir=false)=>({...entry(relative,dir,true),path:path(relative)});
  actions.listDir.mockImplementation(async(relative:string)=>relative ? [item("cache/tracked.tmp"),item("cache/local.tmp")] : [item("cache",true)]);
  actions.status.mockImplementation(async(_connection:unknown,directory:string)=>directory ? [{path:path("cache/tracked.tmp"),status:"current",detail:"Up to date"}] : []);
  await render();expect(rows(path("cache"))[0].classList.contains("text-muted-foreground")).toBe(true);
  await act(async()=>container.querySelector<HTMLButtonElement>('button[aria-label="Expand cache"]')!.click());
  expect(rows(path("cache"))[0].classList.contains("text-muted-foreground")).toBe(false);
  expect(rows(path("cache/tracked.tmp"))[0].classList.contains("text-muted-foreground")).toBe(false);
  expect(rows(path("cache/local.tmp"))[0].classList.contains("text-muted-foreground")).toBe(true);
});

async function filterFiles(term: string, delay = 250) {
  const input = container.querySelector<HTMLInputElement>("input")!;
  await fillText(input, term);
  await act(async () => vi.advanceTimersByTimeAsync(delay));
}

async function openDepot() {
  await render();
  await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Depot")!.click());
}

function depotPage(name: string): P4FileSearch {
  return { hits: [{ ...entry(name), path: `//lib/${name}` }], truncated: false, scope: "" };
}

it("keeps the active depot request when only the surrounding whitespace changes", async () => {
  vi.useFakeTimers();
  let finish!: (value: P4FileSearch) => void;
  actions.depotSearch.mockReturnValueOnce(new Promise<P4FileSearch>(resolve => { finish = resolve; }));
  await openDepot();
  await filterFiles("code", 500);
  await filterFiles(" code ", 500);
  expect(actions.depotSearch).toHaveBeenCalledTimes(1);
  const [connection, term, signal] = actions.depotSearch.mock.calls[0];
  expect(connection).toBe(actions.connection);
  expect(term).toBe("code");
  expect(signal.aborted).toBe(false);
  await act(async () => finish(depotPage("code.ts")));
  expect(rows("//lib/code.ts")).toHaveLength(1);
});

it("aborts a superseded depot search and ignores its late response", async () => {
  vi.useFakeTimers();
  let finish!: (value: P4FileSearch) => void;
  actions.depotSearch
    .mockReturnValueOnce(new Promise<P4FileSearch>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(depotPage("new.ts"));
  await openDepot();
  await filterFiles("never dispatched", 100);
  await filterFiles("old", 500);
  expect(actions.depotSearch).toHaveBeenCalledTimes(1);
  const [, term, signal] = actions.depotSearch.mock.calls[0];
  expect(term).toBe("old");
  await filterFiles("new", 100);
  expect(signal.aborted).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(rows("//lib/new.ts")).toHaveLength(1);
  await act(async () => finish(depotPage("old.ts")));
  expect(rows("//lib/old.ts")).toHaveLength(0);
  expect(rows("//lib/new.ts")).toHaveLength(1);
});

it("starts a fresh depot lookup when returning to a failed or completed term", async () => {
  vi.useFakeTimers();
  actions.depotSearch
    .mockRejectedValueOnce(new Error("Login cancelled"))
    .mockResolvedValueOnce(depotPage("file.ts"))
    .mockResolvedValueOnce(depotPage("file.txt"));
  await openDepot();
  await filterFiles("file", 500);
  const loading = () => container.querySelector("[data-loading-placeholder]");
  expect(loading()).toBeNull();
  for (const file of ["file.ts", "file.txt"]) {
    await filterFiles("");
    await filterFiles("file", 100);
    expect(loading()).not.toBeNull();
    expect(rows("//lib/file.ts")).toHaveLength(0);
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(loading()).toBeNull();
    expect(rows(`//lib/${file}`)).toHaveLength(1);
  }
  expect(actions.depotSearch).toHaveBeenCalledTimes(3);
});

it("limits filtered directory reads across searches and skips stale status requests", async () => {
  vi.useFakeTimers();
  const folders = Array.from({ length: 7 }, (_, index) => entry(`item-${index}`, true));
  actions.search
    .mockResolvedValueOnce({ hits: folders, truncated: false, scope: "" })
    .mockResolvedValueOnce({ hits: [entry("next", true)], truncated: false, scope: "" });
  await render();
  await filterFiles("item");
  const pending: (() => void)[] = [];
  actions.listDir.mockClear().mockImplementation((path: string) =>
    new Promise<P4DirEntry[]>(resolve => pending.push(() => resolve([entry(`${path}/child`)]))));
  actions.status.mockClear();
  const expand = (name: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="Expand ${name}"]`)!.click();
  await act(async () => { folders.forEach(folder => expand(folder.name)); });
  expect(actions.listDir).toHaveBeenCalledTimes(4);
  expect(rows("/workspace/item-6")[0].getAttribute("aria-busy")).toBe("true");
  await filterFiles("next");
  await act(async () => expand("next"));
  expect(actions.listDir).toHaveBeenCalledTimes(4);
  await act(async () => { pending.splice(0).forEach(finish => finish()); });
  expect(actions.listDir).toHaveBeenCalledTimes(5);
  expect(actions.listDir).toHaveBeenLastCalledWith("next");
  expect(actions.status).not.toHaveBeenCalled();
  await act(async () => pending[0]());
  expect(actions.status).toHaveBeenCalledExactlyOnceWith(actions.connection, "/workspace/next", false);
  expect(rows("/workspace/next/child")).toHaveLength(1);
});

it("keeps ignored directories, files, and exclusions distinct in filtered results",async()=>{
  vi.useFakeTimers();actions.search.mockResolvedValue({hits:[entry("cache",true,true),entry("cache/output.tmp",false,true),entry("cache/keep.txt")],truncated:false,scope:""});
  await render();
  await filterFiles("cache");
  expect(rows("/workspace/cache").at(-1)!.classList.contains("text-muted-foreground")).toBe(true);
  expect(rows("/workspace/cache/output.tmp").at(-1)!.classList.contains("text-muted-foreground")).toBe(true);
  expect(rows("/workspace/cache/keep.txt").at(-1)!.classList.contains("text-muted-foreground")).toBe(false);
});

it("shows names before status arrives and discards results after a query change", async () => {
  vi.useFakeTimers();
  const page = (name: string): P4FileSearch => ({ hits: [entry(name)], truncated: false, scope: "" });
  let finish!: (page: P4FileSearch) => void;
  actions.search.mockImplementationOnce((names: (page: P4FileSearch) => void) => {
    names(page("first-hit"));
    return new Promise<P4FileSearch>(resolve => { finish = resolve; });
  }).mockResolvedValueOnce(page("second-hit"));
  await render();
  await filterFiles("first");
  expect(rows("/workspace/first-hit")).toHaveLength(1);
  await filterFiles("second");
  expect(actions.closeSearch).toHaveBeenCalledTimes(2);
  await act(async () => finish(page("stale-hit")));
  expect(rows("/workspace/second-hit")).toHaveLength(1);
  expect(rows("/workspace/stale-hit")).toHaveLength(0);
});

it("recognizes versioned Windows paths despite different casing and separators",async()=>{
  vi.spyOn(navigator,"userAgent","get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");actions.connection={...actions.connection,root:"C:\\workspace"};
  actions.listDir.mockResolvedValue([{...entry("output.tmp",false,true),path:"C:\\workspace\\output.tmp"}]);
  actions.status.mockResolvedValue([{path:"c:/WORKSPACE/OUTPUT.tmp",status:"current",detail:"Up to date"}]);
  await render();expect(rows("C:\\workspace\\output.tmp")[0].classList.contains("text-muted-foreground")).toBe(false);
});

it("selects folder history on a single click and expands only with an arrow or double click",async()=>{
  await render();await act(async()=>rows("/workspace/output.tmp")[0].click());
  const arrow=()=>container.querySelector<HTMLButtonElement>('button[aria-label="Expand cache"],button[aria-label="Collapse cache"]')!;
  await act(async()=>arrow().click());
  expect(container.querySelector('[data-file-view="/workspace/output.tmp"]')).not.toBeNull();
  expect(rows("/workspace/cache")[0].getAttribute("aria-expanded")).toBe("true");
  await act(async()=>rows("/workspace/cache")[0].click());
  expect(container.querySelector('[data-directory-history="/workspace/cache"]')).not.toBeNull();
  expect(rows("/workspace/cache")[0].getAttribute("aria-expanded")).toBe("true");
  await act(async()=>{
    const folder=rows("/workspace/cache")[0];
    folder.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1}));
    folder.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:2}));
    folder.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,detail:2}));
  });
  expect(rows("/workspace/cache")[0].getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector('[data-directory-history="/workspace/cache"]')).not.toBeNull();
  expect(actions.listDir.mock.calls.filter(([path])=>path==="cache")).toHaveLength(1);
});

it("shows names while ignore rules load and honors a collapse during that read", async () => {
  let finish!: (entries: P4DirEntry[]) => void;
  actions.listDir.mockImplementation((relative: string, names: (entries: P4DirEntry[]) => void) => {
    if (!relative) return Promise.resolve([entry("cache", true)]);
    names([entry("cache/local.tmp")]);
    return new Promise<P4DirEntry[]>(resolve => { finish = resolve; });
  });
  await render();
  const arrow = () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand cache"],button[aria-label="Collapse cache"]')!;
  await act(async () => arrow().click());
  expect(rows("/workspace/cache/local.tmp")).toHaveLength(1);
  await act(async () => arrow().click());
  await act(async () => finish([entry("cache/local.tmp", false, true)]));
  expect(rows("/workspace/cache/local.tmp")).toHaveLength(0);
  await act(async () => arrow().click());
  expect(rows("/workspace/cache/local.tmp")[0].classList.contains("text-muted-foreground")).toBe(true);
  expect(actions.listDir.mock.calls.filter(([path]) => path === "cache")).toHaveLength(1);
});

it("shows the workspace root above its children and opens its full history without reloading on collapse", async () => {
  await render();
  const folder = rows("/workspace")[0];
  expect(folder.textContent).toBe("workspace");
  expect(folder.style.paddingLeft).toBe("8px");
  expect(rows("/workspace/cache")[0].style.paddingLeft).toBe("20px");
  await act(async () => folder.click());
  expect(container.querySelector('[data-directory-history="/workspace"]')).not.toBeNull();
  expect(container.querySelector('[role="group"][aria-label="File view"]')).toBeNull();
  expect(folder.getAttribute("aria-expanded")).toBe("true");
  const calls = actions.listDir.mock.calls.length;
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Collapse workspace"]')!.click());
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  expect(rows("/workspace/cache")[0].closest('[hidden]')).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand workspace"]')!.click());
  expect(actions.listDir).toHaveBeenCalledTimes(calls);
  expect(container.querySelector('[data-directory-history="/workspace"]')).not.toBeNull();
});

it("opens a depot folder after its listing succeeds and reuses that listing", async () => {
  let finish!: (files: P4DirEntry[]) => void;
  actions.listDepot.mockImplementation((path: string) => path
    ? new Promise<P4DirEntry[]>(resolve => { finish = resolve; })
    : Promise.resolve([{ ...entry("depot", true), path: "//depot" }]));
  await render();
  await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Depot")!.click());
  const arrow = () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand depot"],button[aria-label="Collapse depot"]')!;
  await act(async () => arrow().click());
  expect(rows("//depot")[0].getAttribute("aria-expanded")).toBe("false");
  await act(async () => arrow().click());
  await act(async () => finish([{ ...entry("child.txt"), path: "//depot/child.txt" }]));
  expect(rows("//depot/child.txt")).toHaveLength(1);
  await act(async () => arrow().click());
  await act(async () => arrow().click());
  expect(rows("//depot/child.txt")).toHaveLength(1);
  expect(actions.listDepot.mock.calls.filter(([path]) => path === "//depot")).toHaveLength(1);
});

it("shows a selectable depot root above every depot and limits its menu to history", async () => {
  actions.listDepot.mockResolvedValue([{ name: "depot", path: "//depot", dir: true, ignored: false, status: "", detail: "" }]);
  await render();
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Depot")!.click());
  const folder = rows("//")[0];
  expect(folder.textContent).toBe("//");
  expect(rows("//depot")[0].style.paddingLeft).toBe("20px");
  await act(async () => folder.click());
  expect(container.querySelector('[data-directory-history="//"]')).not.toBeNull();
  expect(container.querySelector('[role="group"][aria-label="File view"]')).toBeNull();
  await act(async () => folder.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })));
  expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(["History"]);
});

it("keeps filtered matches below the workspace root", async () => {
  vi.useFakeTimers();
  actions.search.mockResolvedValue({ hits: [entry("cache", true), entry("cache/output.tmp")], truncated: false, scope: "" });
  await render();
  await filterFiles("cache");
  const folder = rows("/workspace").at(-1)!;
  expect(folder.closest('[hidden]')).toBeNull();
  expect(rows("/workspace/cache").at(-1)!.style.paddingLeft).toBe("20px");
  await act(async () => folder.click());
  expect(container.querySelector('[data-directory-history="/workspace"]')).not.toBeNull();
});

it("shows the view switch only for files and preserves their selected mode across directory selections", async () => {
  await render();
  expect(container.querySelector('[role="group"][aria-label="File view"]')).toBeNull();
  await act(async () => rows("/workspace/output.tmp")[0].click());
  const views = container.querySelector('[role="group"][aria-label="File view"]')!;
  const file = [...views.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "File")!;
  const history = [...views.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "History")!;
  expect(file.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-file-view="/workspace/output.tmp"]')).not.toBeNull();
  expect(container.querySelector('[data-file-history]')).toBeNull();
  await act(async () => history.click());
  expect(container.querySelector('[data-file-history="/workspace/output.tmp"]')).not.toBeNull();
  expect(container.querySelector('[data-file-view]')).toBeNull();
  await act(async () => file.click());
  await act(async () => rows("/workspace/cache")[0].click());
  expect(container.querySelector('[role="group"][aria-label="File view"]')).toBeNull();
  expect(container.querySelector('[data-directory-history="/workspace/cache"]')).not.toBeNull();
  await act(async () => rows("/workspace/output.tmp")[0].click());
  const restored = container.querySelector('[role="group"][aria-label="File view"]')!;
  const restoredFile = [...restored.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "File")!;
  const restoredHistory = [...restored.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "History")!;
  expect(restoredFile.disabled).toBe(false);
  expect(restoredFile.getAttribute("aria-pressed")).toBe("true");
  await act(async () => restoredHistory.click());
  await act(async () => rows("/workspace/cache")[0].click());
  expect(container.querySelector('[role="group"][aria-label="File view"]')).toBeNull();
  await act(async () => rows("/workspace/output.tmp")[0].click());
  const finalHistory = [...container.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="File view"] button')].find(button => button.textContent === "History")!;
  expect(finalHistory.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-file-history="/workspace/output.tmp"]')).not.toBeNull();
});

it("restores expanded folders only for the same session connection", async () => {
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand cache"]')!.click());
  await render(false);
  await render();
  expect(rows("/workspace/cache/child.txt")).toHaveLength(1);
  actions.connection = {...actions.connection, stream: "//example/next"};
  await render();
  expect(rows("/workspace/cache/child.txt")).toHaveLength(0);
  expect(rows("/workspace/cache")[0].getAttribute("aria-expanded")).toBe("false");
});

it("ignores an obsolete listing that finishes after a newer refresh", async () => {
  let finish!: (files: P4DirEntry[]) => void;
  actions.listDir.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render();
  actions.listDir.mockResolvedValue([entry("new.txt")]);
  actions.epoch++;
  await render();
  await act(async () => { finish([entry("old.txt")]); });
  expect(container.textContent).toContain("new.txt");
  expect(container.textContent).not.toContain("old.txt");
});

it("does not replay a completed move reveal when refreshing a collapsed folder", async () => {
  await render();
  await act(async () => rows("/workspace/output.tmp")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })));
  const move = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.textContent?.trim() === "Rename or move file");
  await act(async () => move!.click());
  await act(async () => container.querySelector<HTMLButtonElement>("[data-move]")!.click());
  expect(rows("/workspace/cache/child.txt")).toHaveLength(1);
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Collapse cache"]')!.click());
  actions.epoch++;
  await render();
  expect(rows("/workspace/cache/child.txt")).toHaveLength(0);
  expect(rows("/workspace/cache")[0].getAttribute("aria-expanded")).toBe("false");
});

it("resumes an interrupted folder read when returning to a cached workspace", async () => {
  await render();
  let finish!: (entries: P4DirEntry[]) => void;
  actions.listDir.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand cache"]')!.click());
  await render(false);
  await render();
  await act(async () => { finish([entry("cache/outdated.txt")]); });
  expect(rows("/workspace/cache/child.txt")).toHaveLength(1);
  expect(rows("/workspace/cache/outdated.txt")).toHaveLength(0);
});
