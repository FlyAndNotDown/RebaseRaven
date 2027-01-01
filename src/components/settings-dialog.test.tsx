// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { dispatchText } from "@/test/input";
import { gitApi } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsDialog } from "@/components/settings-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultPrefs } from "@/lib/prefs";
import { setLanguagePreference } from "@/i18n";
import type { loadSettingsData } from "@/lib/settings-data";

const actions = vi.hoisted(() => ({load:vi.fn(),update:vi.fn()}));
const prefs = {...defaultPrefs,editorId:"vscode",terminalId:"terminal"};
vi.mock("@/state/git-context", () => ({useGitPick:() => ({prefs,updatePrefs:actions.update})}));
vi.mock("@/lib/settings-data", () => ({loadSettingsData:actions.load}));
vi.mock("next-themes", () => ({useTheme:() => ({theme:"dark",setTheme:vi.fn()})}));
vi.mock("@/state/use-analytics", () => ({useAnalyticsSessionAllowed:() => false}));
let root:Root,container:HTMLDivElement,resolve:(data:Awaited<ReturnType<typeof loadSettingsData>>) => void;
function data(editorAvailable=true): Awaited<ReturnType<typeof loadSettingsData>> {
  return {prefs,identity:{name:"Alice",email:"alice@example.com"},editors:[{id:"system",name:"System default app",available:true},{id:"vscode",name:"Visual Studio Code",available:editorAvailable}],terminals:[{id:"auto",name:"System default",available:true},{id:"terminal",name:"Terminal",available:true}],tools:{diffTool:"",mergeTool:""},guiTools:[],gitExecutables:{pathGit:null,active:null},p4Executables:{pathP4:null,active:null},incomplete:false};
}
beforeEach(() => {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});setLanguagePreference("en");vi.resetAllMocks();
  stubResizeObserver();
  actions.load.mockReturnValue(new Promise(done => {resolve=done;}));
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async () => {await act(async () => root.unmount());container.remove();vi.unstubAllGlobals();vi.restoreAllMocks();});
async function render(section:"general"|"git"|"perforce"="general") {await act(async () => root.render(<TooltipProvider><SettingsDialog open initialSection={section} onOpenChange={() => {}} /></TooltipProvider>));}
async function click(text:string) {await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === text)!.click());}

it("forgets only the selected Perforce account and keeps failed removals visible", async () => {
  const account = { user: "alice", port: "ssl:server.example.com:1666" };
  vi.spyOn(p4Api, "savedLogins").mockResolvedValue([account, {...account, user: "bob"}]);
  const forget = vi.spyOn(p4Api, "forgetLogin").mockRejectedValueOnce(new Error("locked")).mockResolvedValue(undefined);
  await render("perforce");
  await act(async () => resolve(data()));
  await click("Forget");
  expect(document.body.textContent).toContain("Could not manage saved passwords");
  await click("Forget");
  expect(forget.mock.calls).toEqual([[account], [account]]);
  expect(document.body.textContent).not.toContain("alice @");
  expect(document.body.textContent).toContain("bob @");
});

it("shows loading placeholders instead of temporary application and preference values", async () => {
  await render();
  expect(document.querySelector('#editor-app')).toBeNull();expect(document.querySelector('#terminal-app')).toBeNull();
  expect(document.querySelector('#language-choice')).toBeNull();expect(document.querySelector('#theme-choice')).toBeNull();
  expect(document.querySelector('[role="status"][aria-label="Loading External Editor"]')).not.toBeNull();
  expect(document.querySelector('[role="status"][aria-label="Loading Terminal"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain("System default app");
  await act(async () => resolve(data()));
  expect(document.querySelector('#editor-app')?.textContent).toContain("Visual Studio Code");
  expect(document.querySelector('#terminal-app')?.textContent).toContain("Terminal");
  expect(document.body.textContent).not.toContain("Author avatars");expect(actions.update).not.toHaveBeenCalled();
});

it("shows proxy preferences directly in General without a separate Network page", async () => {
  await render();
  await act(async () => resolve(data()));
  expect([...document.querySelectorAll("aside button")].map(button => button.textContent)).not.toContain("Network");
  const mode = document.querySelector<HTMLButtonElement>('button[id$="-mode"]')!;
  expect(mode.labels?.[0].textContent).toBe("Proxy");
  await act(async () => mode.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item => item.textContent === "Manual proxy")!.click());
  expect(document.querySelector('input[type="url"]')).not.toBeNull();
  expect(actions.update).not.toHaveBeenCalled();
});

it("saves the prune preference when its label is clicked", async () => {
  actions.update.mockImplementation(async value => value);
  await render("git");
  await act(async () => resolve(data()));
  const toggle = document.querySelector<HTMLButtonElement>('#fetch-prune[role="switch"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle.labels![0].click());
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(actions.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fetchPrune: true }));
});

it("preserves the configured application label when it is unavailable", async () => {
  await render();await act(async () => resolve(data(false)));
  expect(document.querySelector('#editor-app')?.textContent).toContain("Visual Studio Code");
  expect(document.querySelector('#editor-app')?.textContent).not.toContain("System default app");
});

it("keeps provider choices in their Git and Perforce settings sections", async () => {
  await render("git");expect(document.querySelector('[aria-label="Loading Author avatars"]')).not.toBeNull();
  await act(async () => resolve(data()));
  const avatars = document.querySelector('button[aria-labelledby]') as HTMLButtonElement;
  expect(avatars.textContent).toContain("Auto");await act(async () => avatars.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true})));
  expect([...document.querySelectorAll('[role="menuitemradio"]')].map(item => item.textContent)).toEqual(["Auto","Built-in","GitHub","GitLab"]);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
  await click("Perforce");
  const choice = document.querySelector('button[aria-labelledby]') as HTMLButtonElement;
  expect(choice.textContent).toContain("Built-in");await act(async () => choice.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true})));
  expect([...document.querySelectorAll('[role="menuitemradio"]')].map(item => item.textContent)).toEqual(["Built-in"]);
});

it.each(["git", "perforce"] as const)("saves the selected %s executable independently", async section => {
  const loaded = data();
  loaded.prefs = { ...prefs, extraGitPaths: ["/custom/git"], extraP4Paths: ["/custom/p4"] };
  loaded.gitExecutables = { pathGit: "/bin/git", active: "/bin/git" };
  loaded.p4Executables = { pathP4: "/bin/p4", active: "/bin/p4" };
  actions.update.mockImplementation(async value => value);
  await render(section);
  await act(async () => resolve(loaded));
  const tool = section === "git" ? "git" : "p4";
  const picker = [...document.querySelectorAll("button")].find(button => button.textContent?.includes("/bin/" + tool))!;
  await act(async () => picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  const option = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "/custom/" + tool)!;
  await act(async () => option.click());
  expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({
    gitPath: section === "git" ? "/custom/git" : "",
    p4Path: section === "perforce" ? "/custom/p4" : "",
  }));
});

it("serializes Git identity edits and does not duplicate a pending blur on close", async () => {
  let finish!: () => void;
  const save = vi.spyOn(gitApi, "setGitIdentity")
    .mockImplementationOnce(value => new Promise(done => { finish = () => done(value); }))
    .mockImplementation(async value => value);
  try {
    await render("git");
    await act(async () => resolve(data()));
    const input = document.querySelector<HTMLInputElement>("#git-name")!;
    async function editName(name: string) {
      await act(async () => {
        dispatchText(input, name);
        input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
    }
    await editName("First");
    await editName("  Second  ");
    await act(async () => root.render(null));
    expect(save).toHaveBeenCalledExactlyOnceWith({ name: "First", email: "alice@example.com" });
    await act(async () => finish());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ name: "Second", email: "alice@example.com" });
  } finally {
    save.mockRestore();
  }
});
