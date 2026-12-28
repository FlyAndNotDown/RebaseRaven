// @vitest-environment jsdom
import { fillText, pressKey } from "@/test/input";
import { deferred } from "@/test/deferred";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InteractiveRebaseDialog } from "./interactive-rebase-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { chooseChoice } from "@/test/choose-choice";
import { setLanguagePreference } from "@/i18n";
import type { RebaseCommit } from "@/types/git";

const actions=vi.hoisted(() => ({plan:vi.fn(),start:vi.fn(),close:vi.fn()}));
let head:string;
let branch: string;
vi.mock("@/lib/git", () => ({gitApi:{rebasePlan:actions.plan},errorMessage:(error:unknown) => String(error)}));
vi.mock("@/state/git-context", () => ({useGitPick:() => ({activeTabId:"repo:project",snapshot:{repo:{path:"/workspace",headId:head,currentBranch:branch,operation:null}},rebaseInteractive:actions.start})}));
const commits:RebaseCommit[]=[{id:"first",shortId:"aaa111",summary:"First subject",message:"First subject\n\nFirst body\n"},{id:"second",shortId:"bbb222",summary:"Second subject",message:"Second subject\n\nSecond body\n\nTrailer: value\n"}];
let root:Root,container:HTMLDivElement;
beforeEach(() => {Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});setLanguagePreference("en");vi.resetAllMocks();head="second";branch="topic";actions.plan.mockResolvedValue(commits);actions.start.mockResolvedValue(true);container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async () => {await act(async () => root.unmount());container.remove();});
async function render() {await act(async () => root.render(<TooltipProvider><InteractiveRebaseDialog onto={{id:"base",label:"main"}} onOpenChange={actions.close} /></TooltipProvider>));}
function button(text:string) {const found=[...document.querySelectorAll<HTMLButtonElement>('button:not([aria-haspopup])')].find(node => node.textContent?.trim() === text);expect(found,`Missing button: ${text}`).toBeDefined();return found!;}
async function click(text:string) {await act(async () => button(text).click());}
async function action(shortId:string,value:string) {await chooseChoice(document.querySelector<HTMLElement>(`button[aria-label="Action for ${shortId}"]`)!,value);}

it("edits the full message in a separate panel and submits the chosen order and actions", async () => {
  await render();await action("bbb222","reword");const textarea=document.querySelector<HTMLTextAreaElement>('textarea[aria-label="New message"]')!;expect(textarea.value).toBe(commits[1].message);
  await fillText(textarea, "Updated subject\n\nRetained details\n");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-rebase-step="second"] button[aria-label="Move up"]')!.click());
  await click("Start rebase");expect(actions.start).toHaveBeenCalledExactlyOnceWith("base",[{id:"second",action:"reword",message:"Updated subject\n\nRetained details\n"},{id:"first",action:"pick",message:commits[0].message}],{tabId:"repo:project",repoPath:"/workspace",branch:"topic",headId:head});expect(actions.close).toHaveBeenCalledWith(false);
});

it("blocks a leading squash or fixup, empty edited messages, and dropping everything", async () => {
  await render();await action("aaa111","squash");expect(button("Start rebase").disabled).toBe(true);expect(document.querySelector('[role="alert"]')?.textContent).toContain("preceding commit");
  await action("aaa111","pick");await action("bbb222","reword");const textarea=document.querySelector<HTMLTextAreaElement>("textarea")!;
  await fillText(textarea, "  ");
  expect(button("Start rebase").disabled).toBe(true);
  await action("aaa111","drop");await action("bbb222","drop");expect(button("Start rebase").disabled).toBe(true);expect(document.querySelector('[role="alert"]')?.textContent).toContain("at least one");expect(actions.start).not.toHaveBeenCalled();
  await click("Reset plan");expect(button("Start rebase").disabled).toBe(false);
});

it("requires a reload after HEAD changes and preserves the edited plan until then", async () => {
  await render();await action("bbb222","drop");head="new-head";await render();expect(button("Start rebase").disabled).toBe(true);expect(document.querySelector('[role="alert"]')?.textContent).toContain("revision changed");
  expect(document.querySelector('button[aria-label="Action for bbb222"]')?.textContent).toContain("Drop");await click("Reload plan");expect(actions.plan).toHaveBeenCalledTimes(2);expect(button("Start rebase").disabled).toBe(false);
});

it("keeps the edited plan but requires a reload on a different branch at the same tip", async () => {
  await render();
  await action("bbb222", "drop");
  branch = "other";
  await render();
  expect(button("Start rebase").disabled).toBe(true);
  expect(document.querySelector('button[aria-label="Action for bbb222"]')?.textContent).toContain("Drop");
  await click("Reload plan");
  await click("Start rebase");
  expect(actions.start).toHaveBeenCalledWith("base", expect.any(Array), {
    tabId: "repo:project", repoPath: "/workspace", branch: "other", headId: head,
  });
});

it("offers retry when loading fails and prevents duplicate submission", async () => {
  actions.plan.mockRejectedValueOnce(new Error("Could not read commits"));await render();expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not read commits");await click("Retry");expect(actions.plan).toHaveBeenCalledTimes(2);
  await act(async () => {button("Start rebase").click();button("Start rebase").click();});expect(actions.start).toHaveBeenCalledOnce();
});

it("distinguishes a failed read with an empty diagnostic from an empty plan", async () => {
  actions.plan.mockRejectedValueOnce("").mockResolvedValueOnce([]);
  await render();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not load the rebase plan");
  await click("Retry");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("Nothing to rebase");
  expect(button("Start rebase").disabled).toBe(true);
});

it("updates the row actions and editor labels in place on a language change", async () => {
  await render();
  await action("bbb222", "reword");
  await fillText(document.querySelector("textarea")!, "Retain this");
  const original = document.querySelector('[aria-label="Action for bbb222"]');
  await act(async () => setLanguagePreference("zh-CN"));
  const localized = document.querySelector('[aria-label="\u63d0\u4ea4 bbb222 \u7684\u64cd\u4f5c"]');
  expect(localized).toBe(original);
  expect(localized?.textContent).toContain("\u4fee\u6539\u8bf4\u660e");
  expect(document.querySelector("textarea")!.value).toBe("Retain this");
  expect(actions.plan).toHaveBeenCalledOnce();
  await act(async () => setLanguagePreference("en"));
  expect(original?.textContent).toContain("Reword");
});

it("ignores a late plan after closing and reopening", async () => {
  const pending = deferred<RebaseCommit[]>();
  actions.plan.mockReturnValueOnce(pending.promise);
  await render();
  expect(document.querySelector('[role="status"]')).not.toBeNull();
  const signal: AbortSignal = actions.plan.mock.calls[0][2];
  expect(signal.aborted).toBe(false);
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  await render();
  expect(actions.plan.mock.calls[1][2].aborted).toBe(false);
  await act(async () => pending.resolve([]));
  expect(document.querySelectorAll("[data-rebase-step]")).toHaveLength(2);
  expect(button("Start rebase").disabled).toBe(false);
});

it("moves the selected commit with Alt and an arrow while preserving the edited message", async () => {
  await render();
  await action("bbb222", "reword");
  const text = document.querySelector("textarea")!;
  await fillText(text, "Revised");
  const row = document.querySelector<HTMLButtonElement>('[data-rebase-step="second"] button[title]')!;
  const order = () => [...document.querySelectorAll<HTMLElement>("[data-rebase-step]")].map(node => node.dataset.rebaseStep);
  expect(await pressKey(row, "ArrowUp")).toBe(false);
  expect(await pressKey(row, "ArrowUp", { altKey: true })).toBe(true);
  expect(order()).toEqual(["second", "first"]);
  await pressKey(row, "ArrowUp", { altKey: true });
  expect(order()).toEqual(["second", "first"]);
  await pressKey(row, "ArrowDown", { altKey: true });
  expect(order()).toEqual(["first", "second"]);
  expect(row.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector("textarea")!.value).toBe("Revised");
});
