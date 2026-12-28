// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { chooseChoice } from "@/test/choose-choice";
import { fillText, pressKey } from "@/test/input";
import { deferred } from "@/test/deferred";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { P4GetRevisionDialog, type P4RevisionTarget } from "@/components/p4/p4-get-revision-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import type { Activity } from "@/types/git";

const actions = vi.hoisted(() => ({
  getRevision: vi.fn(), revisionTargets: vi.fn(), open: vi.fn(), cancelActivity: vi.fn(), closed: vi.fn(),
  connection: { root: "/workspace" }, activities: [] as Activity[],
}));
vi.mock("@/state/p4-context", () => ({useP4Pick:() => ({connection:actions.connection,busy:false,getRevision:actions.getRevision})}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: actions.open }));
vi.mock("@/state/activity-context", () => ({useActivityActions:() => ({cancelActivity:actions.cancelActivity}),useActivity:(id: string) => actions.activities.find(item => item.id === id && item.cancellable)}));
vi.mock("@/lib/p4", () => ({p4Api:{revisionTargets:actions.revisionTargets},relativeToRoot:(_root:string,path:string) => path}));
vi.mock("@/components/p4/p4-revision-picker", () => ({P4RevisionPicker:() => null}));
let root:Root, container:HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});setLanguagePreference("en");vi.resetAllMocks();
  stubResizeObserver();
  actions.activities = [];
  actions.getRevision.mockResolvedValue("Preview result");actions.revisionTargets.mockResolvedValue(["//depot/a.txt"]);
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function render(target:P4RevisionTarget) {await act(async () => root.render(<TooltipProvider><P4GetRevisionDialog target={target} onClose={actions.closed} /></TooltipProvider>));}
function button(label:string) {return [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === label)!;}
async function click(label:string) {await act(async () => button(label).click());}
async function change(label:string,value:string,select=false) {
  const element = document.querySelector<HTMLElement>(`${select ? "button" : "input"}[aria-label="${label}"]`)!;
  if (select) await chooseChoice(element, value);
  else await fillText(element, value);
}

it("adds a typed target only on a confirmed Enter outside composition", async () => {
  await render({path: "//depot/a.txt", recursive: false});
  await click("Add");
  const path = document.querySelector<HTMLInputElement>('input[aria-label="File or folder path"]')!;
  await fillText(path, "//depot/b.txt");
  expect(await pressKey(path, "Enter", { keyCode: 229 })).toBe(false);
  expect(path.value).toBe("//depot/b.txt");
  expect(document.querySelectorAll('button[aria-label="Remove"]')).toHaveLength(1);
  expect(await pressKey(path, "Enter")).toBe(true);
  expect(path.value).toBe("");
  expect(document.querySelectorAll('button[aria-label="Remove"]')).toHaveLength(2);
  expect(actions.getRevision).not.toHaveBeenCalled();
});

it("keeps exact picker paths, removing only repeated files of the same type", async () => {
  const file = "/workspace/notes.txt";
  actions.open.mockResolvedValueOnce([file + " ", file, file + " ", file, ""]).mockResolvedValueOnce([file, file]);
  await render({ path: file, recursive: false });
  await click("Add");
  await click("Browse");
  await change("File or folder path", "folder", true);
  await click("Browse");
  await click("Preview");
  expect(actions.getRevision.mock.lastCall?.[0].targets).toEqual([
    { path: file, recursive: false },
    { path: file + " ", recursive: false },
    { path: file, recursive: true },
  ]);
});

it("allows only one picker or revision action at a time and releases the dialog after dismissal", async () => {
  const picker = deferred<string[] | null>();
  actions.open.mockReturnValue(picker.promise);
  await render({ path: "//depot/a.txt", recursive: false });
  await click("Add");
  await act(async () => {
    button("Browse").click();
    button("Browse").click();
    button("Get revision").click();
  });
  expect(actions.open).toHaveBeenCalledOnce();
  expect(actions.getRevision).not.toHaveBeenCalled();
  expect(button("Preview").disabled).toBe(true);
  expect(button("Get revision").disabled).toBe(true);
  await act(async () => picker.resolve(null));
  expect(button("Preview").disabled).toBe(false);
  await click("Preview");
  expect(actions.getRevision).toHaveBeenCalledOnce();
});

it("deduplicates changelist targets and discards picker results after switching the request", async () => {
  const picker = deferred<string[]>();
  actions.open.mockReturnValue(picker.promise);
  await render({ path: "//depot/old", recursive: false });
  await click("Add");
  await click("Browse");
  actions.revisionTargets.mockResolvedValue(["//depot/b", "//depot/a", "//depot/b"]);
  await render({ changeId: "42" });
  await act(async () => picker.resolve(["/workspace/old.txt"]));
  await click("Preview");
  expect(actions.getRevision.mock.lastCall?.[0]).toMatchObject({
    mode: "changelist", value: "42", targets: [
      { path: "//depot/b", recursive: false }, { path: "//depot/a", recursive: false },
    ],
  });
});

it("keeps a large target list bounded and removes the right row after scrolling", async () => {
  const paths = Array.from({ length: 2000 }, (_, index) => `//depot/asset-${index}.txt`);
  actions.revisionTargets.mockResolvedValueOnce(paths);
  await render({ changeId: "42" });
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove"]')];
  expect(rows().length).toBeLessThan(30);
  expect(rows()[0].parentElement?.textContent).toContain("asset-0.txt");
  expect(rows().at(-1)?.parentElement?.textContent).toContain("asset-1999.txt");
  expect(rows().at(-2)?.parentElement?.textContent).not.toContain("asset-1998.txt");
  const viewport = rows()[0].parentElement!.parentElement!;
  await act(async () => {
    viewport.scrollTop = (paths.length - 4) * 36;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(rows()[0].parentElement?.textContent).toContain("asset-0.txt");
  expect(rows().at(-2)?.parentElement?.textContent).toContain("asset-1998.txt");
  await act(async () => rows().at(-1)!.click());
  await click("Preview");
  const targets = actions.getRevision.mock.lastCall?.[0].targets;
  expect(targets).toHaveLength(1999);
  expect(targets[0].path).toBe(paths[0]);
  expect(targets.at(-1).path).toBe(paths[1998]);
});

it("preselects a changelist and previews mixed file and folder targets before syncing", async () => {
  await render({changeId:"1200"});
  expect((document.querySelector('input[aria-label="Revision"]') as HTMLInputElement).value).toBe("1200");
  await click("Add");await change("File or folder path","folder",true);await change("File or folder path","//depot/docs");
  const add=[...document.querySelectorAll("button")].filter(item => item.textContent?.trim() === "Add").at(-1)!;
  await act(async () => add.click());
  await click("Preview");
  expect(actions.getRevision).toHaveBeenLastCalledWith(expect.objectContaining({targets:[{path:"//depot/a.txt",recursive:false},{path:"//depot/docs",recursive:true}],paths:[],mode:"changelist",value:"1200",preview:true}), expect.any(Function));
  expect(actions.closed).not.toHaveBeenCalled();expect(document.querySelector('[role="status"]')?.textContent).toBe("Preview result");
  await change("At changelist","before",true);
  expect(document.querySelector('[role="status"]')).toBeNull();
  await click("Get revision");
  expect(actions.getRevision).toHaveBeenLastCalledWith(expect.objectContaining({mode:"beforeChangelist",value:"1200",changelistFilesOnly:false,preview:false}), expect.any(Function));
  expect(actions.closed).toHaveBeenCalledOnce();
});

it("disables preview and sync after the last target is removed", async () => {
  await render({path:"//depot/a.txt",recursive:false});
  await act(async () => (document.querySelector('button[aria-label="Remove"]') as HTMLButtonElement).click());
  expect(button("Preview").disabled).toBe(true);expect(button("Get revision").disabled).toBe(true);expect(actions.getRevision).not.toHaveBeenCalled();
});

it("opens file revisions directly and keeps force and safe update mutually exclusive", async () => {
  await render({path:"//depot/a.txt",recursive:false,revision:"4"});
  const checks=() => [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
  await act(async () => checks()[0].click());await act(async () => checks()[1].click());
  await click("Preview");expect(actions.getRevision).toHaveBeenCalledWith(expect.objectContaining({mode:"revision",value:"4",safe:true,force:false}), expect.any(Function));
});

it("cancels its own revision request while preserving the selected targets and revision", async () => {
  let finish!: (value: null) => void;
  const pending = new Promise<null>(resolve => { finish = resolve; });
  actions.getRevision.mockImplementationOnce((_request, onActivity: (id: string) => void) => {
    actions.activities = [
      { id: "other", tabId: "p4:/workspace", label: "Getting latest", cancellable: true },
      { id: "revision", tabId: "p4:/workspace", label: "Getting revision", progress: 38, cancellable: true },
    ];
    onActivity("revision");
    return pending;
  });
  await render({ path: "//depot/a.txt", recursive: false, revision: "4" });
  await click("Get revision");
  expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("38");
  await click("Cancel");
  expect(actions.cancelActivity).toHaveBeenCalledExactlyOnceWith("revision");
  await act(async () => finish(null));
  expect(document.querySelector('[role="progressbar"]')).toBeNull();
  expect(actions.closed).not.toHaveBeenCalled();
  expect((document.querySelector('input[aria-label="Revision"]') as HTMLInputElement).value).toBe("4");
  expect(button("Get revision").disabled).toBe(false);
});
