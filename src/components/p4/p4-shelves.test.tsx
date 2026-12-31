// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { pressKey } from "@/test/input";
import { button as dialogButton, dialog } from "@/test/dialog";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { P4Shelves } from "./p4-shelves";
import { P4ChangeDialog } from "./p4-change-dialog";
import { P4Pending } from "./p4-pending";
import { PendingRestoreShelfDialog, RestoreShelfDialog } from "./p4-restore-shelf-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import type { P4Changelist } from "@/types/p4";

const calls = vi.hoisted(() => ({listShelves:vi.fn(),shelfDetail:vi.fn(),shelfDiff:vi.fn(),listUsers:vi.fn(),listClients:vi.fn(),previewUnshelve:vi.fn(),restoreShelf:vi.fn(),placeFiles:vi.fn(),selectFile:vi.fn(),setView:vi.fn(),closed:vi.fn()}));
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => model }));
vi.mock("@/state/workspace-context", () => ({useWorkspacePick:() => ({p4PendingExpanded:{"/workspace":["change:120","shelf:120"]}})}));
vi.mock("@/components/p4/p4-diff", () => ({P4Diff:({empty}:{empty:string}) => <div>{empty}</div>}));
vi.mock("@/components/p4/p4-stream-work", () => ({P4StreamDiffDialog:() => null}));
vi.mock("@/components/revision-meta", () => ({AuthorName:({name}:{name:string}) => <span>{name}</span>}));
vi.mock("@/components/ui/resizable", () => ({ResizablePanelGroup:({children}:{children:ReactNode}) => <div>{children}</div>,ResizablePanel:({children}:{children:ReactNode}) => <div>{children}</div>,ResizableHandle:() => null}));
vi.mock("@/components/p4/p4-filter-menu", () => ({withCurrent:(options:string[],current:string) => [...new Set([...options,current])],P4FilterMenu:({label,value,onChange}:{label:string;value:string;onChange:(value:string)=>void}) => <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}><option value="">All</option><option value="alice">alice</option><option value="main">main</option></select>}));

const shelf: P4Changelist = {status:"pending",shelved:true,id:"120",description:"Improve settings\n\nKeep configuration together.",user:"alice",client:"main",time:0,files:["//depot/app.ts","//depot/theme.ts"].map(depotPath => ({depotPath,localPath:"",action:"edit",rev:"1",digest:"abc",fileSize:"42",shelved:true,binary:false,status:"edit",detail:""}))};
const preview = {fingerprint:"reviewed",output:"2 files to unshelve",target:"/workspace",needsResolve:false};
function workspace() {
  const pending: P4Changelist[] = [{ ...shelf, id: "default", shelved: false, files: [] }, { ...shelf, files: [] }];
  return {
    ...calls,
    connection: { root: "/workspace", port: "example:1666", user: "alice", client: "main", stream: "//project/dev" },
    selectedChange: "default", busy: false, pending,
    pendingShelves: { [shelf.id]: { status: "ready", detail: shelf } },
    selectChange: (id: string) => { model.selectedChange = id; },
    deleteSelectedShelf: vi.fn(), deleteChange: vi.fn(), shelveSelected: vi.fn(), revertUnchanged: vi.fn(), revertPaths: vi.fn(),
  };
}
let model: ReturnType<typeof workspace>;
let root:Root, container:HTMLDivElement;
async function render(modal=false) { await act(async () => root.render(<TooltipProvider>{modal ? <RestoreShelfDialog detail={shelf} onClose={calls.closed} /> : <P4Shelves />}</TooltipProvider>)); }
function button(label:string) {const result=[...document.querySelectorAll('button')].find(node => node.textContent?.trim() === label);expect(result,`Missing button: ${label}`).toBeDefined();return result!;}
async function click(label:string) {await act(async () => button(label).click());}
async function field(selector:string,value:string,select=false) {
  const node=document.querySelector(selector)!;
  await act(async () => {Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype,"value")!.set!.call(node,value);node.dispatchEvent(new Event(select ? "change" : "input",{bubbles:true}));});
}
async function selectTarget(label: string) {
  await pressKey(dialogButton("Open changes in pending changelist"), "Enter");
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)!;
  await act(async () => item.click());
}
async function toggle(path:string) {await act(async () => (document.querySelector(`[role="checkbox"][aria-label="${path}"]`) as HTMLButtonElement).click());}
beforeEach(() => {
  stubResizeObserver();
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});setLanguagePreference("en");vi.resetAllMocks();
  model = workspace();
  calls.listShelves.mockResolvedValue({changes:[shelf],hasMore:false,scannedThrough:null});calls.shelfDetail.mockResolvedValue(shelf);calls.shelfDiff.mockResolvedValue(null);calls.listUsers.mockResolvedValue(["alice"]);calls.listClients.mockResolvedValue(["main"]);calls.previewUnshelve.mockResolvedValue(preview);calls.restoreShelf.mockResolvedValue(undefined);
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async () => {await act(async () => root.unmount());container.remove();vi.unstubAllGlobals();});

async function renderPending() {
  await act(async () => root.render(<TooltipProvider><P4Pending /></TooltipProvider>));
}

async function pendingAction(label: string) {
  const row = container.querySelector('[data-drop="open"][data-change="120"]')!;
  await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })); });
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label);
  await act(async () => action!.click());
}

it.each(["selection", "connection", "shelf"] as const)("withdraws a shelf deletion after the %s changes", async reason => {
  await renderPending();
  await pendingAction("Delete shelf");
  expect(dialog().textContent).toContain("Delete shelf 120?");
  const { pending, connection } = model;
  if (reason === "connection") model.connection = { ...model.connection, client: "other" };
  if (reason === "selection") model.selectedChange = "default";
  if (reason === "shelf") model.pending = model.pending.map(change => ({ ...change, shelved: false }));
  await renderPending();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  model.pending = pending;
  model.selectedChange = "120";
  model.connection = connection;
  await renderPending();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(model.deleteSelectedShelf).not.toHaveBeenCalled();
});

it("allows cancelling shelf removal and blocks confirmation during another operation", async () => {
  await renderPending();
  await pendingAction("Delete shelf");
  await click("Cancel");
  expect(model.deleteSelectedShelf).not.toHaveBeenCalled();
  await pendingAction("Delete shelf");
  model.busy = true;
  await renderPending();
  expect(dialogButton("Delete").disabled).toBe(true);
  model.busy = false;
  await renderPending();
  await click("Delete");
  expect(model.deleteSelectedShelf).toHaveBeenCalledExactlyOnceWith("120", model.connection);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("rechecks empty changelists and allows retrying a failed deletion", async () => {
  const empty = { ...shelf, shelved: false, files: [] };
  model.pending = [empty];
  model.deleteChange.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await renderPending();
  await pendingAction("Delete changelist");
  model.pending = [shelf];
  await renderPending();
  expect(dialogButton("Delete changelist").disabled).toBe(true);
  model.pending = [empty];
  await renderPending();
  await click("Delete changelist");
  expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
  await click("Delete changelist");
  expect(model.deleteChange).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("updates the pending summary and uses the latest changelist when its menu opens", async () => {
  await renderPending();
  expect(container.querySelector('[aria-label*="Needs resolve"]')).toBeNull();
  const files = [{ ...shelf.files[0], shelved: false, status: "conflict" }];
  model.pending = [{ ...shelf, description: "Resolve a rename", files }];
  await renderPending();
  expect(container.querySelector('[aria-label*="Needs resolve"]')).not.toBeNull();
  expect(container.textContent).toContain("Resolve a rename");
  await pendingAction("Revert if unchanged");
  expect(model.revertUnchanged).toHaveBeenCalledExactlyOnceWith({ changeId: shelf.id });
  await pendingAction("Shelve");
  expect(model.selectedChange).toBe(shelf.id);
  expect(model.shelveSelected).toHaveBeenCalledExactlyOnceWith(shelf.id, model.connection);
});

it("keeps the reviewed file version across refreshes and excludes shelf entries from revert", async () => {
  const added = { ...shelf.files[0], action: "add", shelved: false };
  model.pending = [{ ...shelf, files: [added, shelf.files[1]] }];
  model.revertPaths.mockResolvedValue(true);
  await renderPending();
  await pendingAction("Revert");
  await act(async () => dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  model.pending = [{ ...shelf, files: [{ ...added, rev: "2", action: "edit" }] }];
  await renderPending();
  await click("Revert");
  expect(model.revertPaths).toHaveBeenCalledExactlyOnceWith(model.connection, [
    { change: shelf.id, path: added.depotPath, action: "add", rev: "1" },
  ], true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("places a shelf selection at its drop target once and ignores cancelled drags", async () => {
  await renderPending();
  const file = button("app.ts");
  const target = container.querySelector<HTMLElement>('[data-drop="open"][data-change="default"]')!;
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
  async function drag(end: "pointerup" | "pointercancel") {
    await act(async () => {
      file.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, button: 0 }));
      window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 20, buttons: 1 }));
      window.dispatchEvent(new PointerEvent(end, { pointerId: 1, clientX: 20 }));
    });
  }
  try {
    await act(async () => { file.click(); button("theme.ts").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })); });
    await drag("pointercancel");
    expect(calls.placeFiles).not.toHaveBeenCalled();
    await drag("pointerup");
    expect(calls.placeFiles).toHaveBeenCalledExactlyOnceWith(shelf.files.map(entry => ({
      path: entry.depotPath, change: shelf.id, shelved: true,
    })), "default", false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(calls.previewUnshelve).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document, "elementFromPoint");
  }
});

it("browses shelves without selecting restore files and moves restoration into a modal", async () => {
  await render();expect(calls.listShelves).toHaveBeenCalledWith("","",null,0,expect.any(AbortSignal));
  await act(async () => (document.querySelector('button[aria-pressed]') as HTMLButtonElement).click());
  expect(document.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
  expect(document.querySelector('[aria-label="Pending changelist"]')).toBeNull();
  await click("Restore…");expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelectorAll('[role="checkbox"]')).toHaveLength(3);
  expect(calls.previewUnshelve).not.toHaveBeenCalled();expect(calls.restoreShelf).not.toHaveBeenCalled();
});

it("passes user and workspace filters together and resets the workspace when the user changes", async () => {
  await render();await field('select[aria-label="User"]',"alice",true);await field('select[aria-label="Workspace"]',"main",true);
  expect(calls.listShelves).toHaveBeenLastCalledWith("alice","main",null,0,expect.any(AbortSignal));
  await field('select[aria-label="User"]',"",true);expect(calls.listShelves).toHaveBeenLastCalledWith("","",null,0,expect.any(AbortSignal));
});

it("ignores an earlier shelf response after the filters change", async () => {
  let finish!: (page: {changes:P4Changelist[];hasMore:boolean;scannedThrough:null}) => void;
  calls.listShelves.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
  calls.listShelves.mockResolvedValueOnce({changes:[{...shelf,id:"200",description:"Filtered shelf"}],hasMore:false,scannedThrough:null});
  await render();
  const signal = calls.listShelves.mock.calls[0][4];
  await field('select[aria-label="User"]',"alice",true);
  expect(signal.aborted).toBe(true);
  expect(document.body.textContent).toContain("Filtered shelf");
  await act(async () => finish({changes:[shelf],hasMore:false,scannedThrough:null}));
  expect(document.body.textContent).toContain("Filtered shelf");expect(document.body.textContent).not.toContain("Improve settings");
});

it("restores the selected files to their destination without requiring a preview", async () => {
  model.pending.push({ ...shelf, id: "121", shelved: false, files: [] });
  await render(true);
  await toggle("//depot/theme.ts");
  await selectTarget("121");
  await click("Restore 1 file");
  expect(calls.restoreShelf).toHaveBeenCalledExactlyOnceWith({
    changeId: "120", target: "121", files: ["//depot/app.ts"], stream: "",
  }, undefined);
  expect(calls.previewUnshelve).not.toHaveBeenCalled();
  expect(calls.closed).toHaveBeenCalledOnce();
});

it("blocks restore after losing a destination and keeps picked files for a different target", async () => {
  model.selectedChange = shelf.id;
  await render(true);
  await toggle("//depot/theme.ts");
  await click("Preview");
  model.pending = [{ ...shelf, user: "another" }];
  await render(true);
  expect(button("Preview").disabled).toBe(true);
  expect(button("Restore 1 file").disabled).toBe(true);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("no longer available");
  await click("Restore 1 file");
  expect(calls.restoreShelf).not.toHaveBeenCalled();
  await selectTarget("Default changelist");
  expect(document.querySelector("pre")).toBeNull();
  await click("Restore 1 file");
  expect(calls.restoreShelf).toHaveBeenCalledExactlyOnceWith({
    changeId: shelf.id, target: "default", files: ["//depot/app.ts"], stream: "",
  }, undefined);
});

it("shows the shared shelf directory once and disambiguates matching filenames", async () => {
  const directory = "//depot/render/";
  const files = ["surface-pass", "surface-cache"].map(folder => ({
    ...shelf.files[0], depotPath: directory + folder + "/shader.txt",
  }));
  await act(async () => root.render(<TooltipProvider><RestoreShelfDialog detail={{ ...shelf, files }} onClose={calls.closed} /></TooltipProvider>));
  expect(document.querySelectorAll(`[title="${directory}"]`)).toHaveLength(1);
  for (const file of files) {
    const checkbox = document.querySelector(`[role="checkbox"][aria-label="${file.depotPath}"]`)!;
    const row = checkbox.closest("label")!;
    expect(row.textContent).toBe("shader.txt" + file.depotPath.split("/").at(-2));
    expect(row.querySelector(`[title="${file.depotPath}"]`)).not.toBeNull();
  }
});

it("disables restore for an empty selection and while a restore is running", async () => {
  let finish!: () => void;
  calls.restoreShelf.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  await render(true);
  await toggle("//depot/theme.ts");
  await toggle("//depot/app.ts");
  expect(button("Preview").disabled).toBe(true);
  expect(button("Restore 0 files").disabled).toBe(true);
  await toggle("//depot/theme.ts");
  await click("Restore 1 file");
  expect(button("Restore 1 file").disabled).toBe(true);
  await click("Restore 1 file");
  expect(calls.restoreShelf).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(calls.closed).toHaveBeenCalledOnce();
});

it("invalidates the preview when the selection, mapping or destination changes", async () => {
  model.pending.push({ ...shelf, id: "121", shelved: false, files: [] });
  await render(true);
  await click("Preview");
  expect(document.querySelector("pre")?.textContent).toBe(preview.output);
  await toggle("//depot/theme.ts");
  expect(document.querySelector("pre")).toBeNull();
  await click("Preview");
  await field("#shelf-stream-mapping", "//depot/dev");
  expect(document.querySelector("pre")).toBeNull();
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')].every(node => node.disabled)).toBe(true);
  await click("Preview");
  await selectTarget("121");
  expect(document.querySelector("pre")).toBeNull();
  await click("Restore 2 files");
  expect(calls.restoreShelf).toHaveBeenCalledWith({
    changeId: "120", target: "121", files: shelf.files.map(file => file.depotPath), stream: "//depot/dev",
  }, undefined);
});

it("checks an optional preview at restore time and keeps a rejected restore open", async () => {
  const stale = new Error("The workspace changed. Preview again.");
  calls.restoreShelf.mockRejectedValueOnce(stale).mockRejectedValueOnce(stale);
  await render(true);
  await click("Preview");
  await click("Restore 2 files");
  expect(calls.restoreShelf).toHaveBeenCalledExactlyOnceWith({
    changeId: "120", target: "default", files: shelf.files.map(file => file.depotPath), stream: "",
  }, preview);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("workspace changed");
  expect(calls.closed).not.toHaveBeenCalled();
  expect(document.querySelector("pre")).toBeNull();
  await click("Restore 2 files");
  expect(calls.restoreShelf.mock.lastCall?.[1]).toBe(preview);
  const updated = { ...preview, fingerprint: "updated" };
  calls.previewUnshelve.mockResolvedValueOnce(updated);
  await click("Preview");
  await click("Restore 2 files");
  expect(calls.restoreShelf.mock.lastCall?.[1]).toBe(updated);
  expect(calls.closed).toHaveBeenCalledOnce();
});

it("opens the pending shelf from its menu and restores only the selected files in the current stream", async () => {
  const source = {...shelf, files: shelf.files.map(file => ({...file, depotPath: file.depotPath.replace("//depot/", "//project/main/")}))};
  calls.shelfDetail.mockResolvedValue(source);
  await act(async () => root.render(<TooltipProvider><PendingRestoreShelfDialog id="120" initialTarget="default"
    initialFiles={["//project/main/app.ts"]} onClose={calls.closed} /></TooltipProvider>));
  expect(calls.shelfDetail).toHaveBeenCalledExactlyOnceWith("120");
  expect(dialog().textContent).toContain("Automatic mapping by relative path");
  expect(dialog().querySelector('[title="//project/main"]')).not.toBeNull();
  expect(document.body.textContent).toContain("//project/dev");
  await click("Restore 1 file");
  expect(calls.restoreShelf).toHaveBeenCalledWith({changeId:"120",target:"default",files:["//project/main/app.ts"],stream:""}, undefined);
});

it("shows nested stream roots and retains the selection when the override is cleared", async () => {
  model.connection.stream = "//project/team/dev";
  const files = shelf.files.map(file => ({...file, depotPath: file.depotPath.replace("//depot/", "//project/team/main/src/")}));
  await act(async () => root.render(<TooltipProvider><RestoreShelfDialog detail={{...shelf, files}}
    initialFiles={[files[0].depotPath]} onClose={calls.closed} /></TooltipProvider>));
  expect(dialog().querySelector('[title="//project/team/main"]')).not.toBeNull();
  expect(dialog().querySelector('[title="//project/team/main/src/"]')?.textContent).toBe("src/");
  await field("#shelf-stream-mapping", "//project/team/dev");
  expect(dialog().textContent).not.toContain("Automatic mapping");
  expect(button("Restore 2 files").disabled).toBe(false);
  await field("#shelf-stream-mapping", "");
  const mapped = {...preview, needsResolve: true};
  calls.previewUnshelve.mockResolvedValueOnce(mapped);
  await click("Preview");
  expect(dialog().querySelector('[role="status"]')?.textContent).toContain("1 file matched · Run Resolve before submitting");
  const request = {changeId: shelf.id, target: "default", files: [files[0].depotPath], stream: ""};
  expect(calls.previewUnshelve).toHaveBeenCalledExactlyOnceWith(request);
  await click("Restore 1 file");
  expect(calls.restoreShelf).toHaveBeenCalledExactlyOnceWith(request, mapped);
});

it("keeps an unmapped shelf open so the user can exclude the missing file", async () => {
  const files = shelf.files.map(file => ({...file, depotPath: file.depotPath.replace("//depot/", "//project/main/")}));
  calls.restoreShelf.mockRejectedValueOnce(new Error("No matching target file for //project/dev/theme.ts."));
  await act(async () => root.render(<TooltipProvider><RestoreShelfDialog detail={{...shelf, files}} onClose={calls.closed} /></TooltipProvider>));
  await click("Restore 2 files");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("//project/dev/theme.ts");
  expect(calls.closed).not.toHaveBeenCalled();
  await toggle(files[1].depotPath);
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await click("Restore 1 file");
  expect(calls.restoreShelf).toHaveBeenLastCalledWith({changeId: shelf.id, target: "default", files: [files[0].depotPath], stream: ""}, undefined);
});

it.each(["submit", "submitShelf"] as const)("reviews all files by default and sends only the checked paths for %s", async mode => {
  const submit = vi.fn(async () => false);
  const shelved = mode === "submitShelf";
  const label = shelved ? "Submit shelved" : "Submit changelist";
  const files = shelf.files.map(file => ({ ...file, shelved }));
  const renderSubmit = async (ready: boolean) => act(async () => root.render(
    <TooltipProvider>
      <P4ChangeDialog request={{ id: shelf.id, description: shelf.description, mode }}
        source={ready ? { files, stream: false } : null}
        openedCount={shelved ? 0 : files.length} shelved={shelved} available busy={false}
        onConfirm={submit} onClose={calls.closed} />
    </TooltipProvider>,
  ));
  if (shelved) {
    await renderSubmit(false);
    expect(button(label).disabled).toBe(true);
  }
  await renderSubmit(true);
  const all = document.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  expect(all.getAttribute("aria-checked")).toBe("true");
  await act(async () => all.click());
  expect(button(label).disabled).toBe(true);
  await toggle("//depot/theme.ts");
  expect(all.getAttribute("aria-checked")).toBe("mixed");
  if (shelved) expect(document.body.textContent).toContain("keep the original shelf intact");
  await click(label);
  expect(submit).toHaveBeenCalledExactlyOnceWith(shelf.description, {
    files: [{ depotPath: "//depot/theme.ts", action: "edit", rev: "1", digest: "abc", fileSize: "42" }], total: 2, stream: false,
  });
  expect(calls.closed).not.toHaveBeenCalled();
  expect(all.getAttribute("aria-checked")).toBe("mixed");
  await act(async () => all.click());
  await click(label);
  expect(submit).toHaveBeenLastCalledWith(shelf.description, {
    files: ["//depot/app.ts", "//depot/theme.ts"].map(depotPath => ({ depotPath, action: "edit", rev: "1", digest: "abc", fileSize: "42" })), total: 2, stream: false,
  });
});

it("distinguishes a failed shelf diff from an empty diff and retries only that file", async () => {
  calls.shelfDiff.mockRejectedValueOnce(new Error("Read failed"));
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>("button[aria-pressed]")!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Read failed");
  expect(container.textContent).not.toContain("No text differences");
  await click("Retry");
  expect(calls.shelfDiff.mock.calls).toEqual([["//depot/app.ts", "120", expect.any(AbortSignal)], ["//depot/app.ts", "120", expect.any(AbortSignal)]]);
  expect(calls.shelfDetail).toHaveBeenCalledOnce();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("No text differences");
});

it("looks beyond the first page without treating an incomplete scan as empty", async () => {
  calls.listShelves.mockResolvedValueOnce({changes:[shelf],hasMore:true,scannedThrough:120})
    .mockResolvedValueOnce({changes:[{...shelf,id:"90"}],hasMore:true,scannedThrough:90})
    .mockResolvedValueOnce({changes:[{...shelf,id:"60",description:"Older fix"}],hasMore:false,scannedThrough:60});
  await render();
  vi.useFakeTimers();
  try {
    await field("form input", "older");
    // Flush both the debounced scan and React's page update before clicking Load more.
    await act(async () => vi.runOnlyPendingTimersAsync());
  } finally {
    vi.useRealTimers();
  }
  expect(calls.listShelves).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("No matches in loaded shelves");
  await click("Load more");
  expect(container.textContent).toContain("Older fix");
  expect(calls.listShelves).toHaveBeenLastCalledWith("", "", 90, 2, expect.any(AbortSignal));
});
