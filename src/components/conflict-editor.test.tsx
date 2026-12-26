// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConflictEditor, ConflictTextEditor } from "@/components/conflict-editor";
import { gitApi } from "@/lib/git";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";

const prefs = { diffSplit: false };
const setDiffOptions = vi.fn(async ({ split }: { split: boolean }) => { prefs.diffSplit = split; });
vi.mock("@/state/workspace-context", () => ({ useWorkspacePick: () => ({ prefs, setDiffOptions }) }));
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ saveConflict: save, runMergetool: external }) }));
let root: Root, container: HTMLDivElement;
const save = vi.fn(); const external = vi.fn();
const initial = "header\n<<<<<<< current\nlocal\n=======\nincoming\n>>>>>>> incoming\ntail\n";
async function render() { await act(async () => root.render(<TooltipProvider><ConflictTextEditor path="src/app.ts" initialText={initial} current="Current" incoming="Incoming" onSave={save} onExternal={external} /></TooltipProvider>)); }
function button(label: string) { const result = [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === label || item.getAttribute("aria-label") === label); expect(result, label).toBeDefined(); return result!; }
async function click(label: string) { await act(async () => button(label).click()); }
async function changeText(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
}
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); setLanguagePreference("en"); vi.clearAllMocks(); prefs.diffSplit = false; Object.assign(HTMLElement.prototype, { scrollIntoView: vi.fn() }); container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); });

it("saves against the original Git preview and keeps edits after a refused write", async () => {
  vi.spyOn(gitApi, "conflictView").mockResolvedValue({
    path: "notes.txt", text: initial.replace(/\n/g, "\r\n"), binary: false, fingerprint: "reviewed",
  });
  save.mockResolvedValueOnce(false);
  await act(async () => root.render(
    <TooltipProvider><ConflictEditor path="notes.txt" repoPath="/project" rebasing={false} /></TooltipProvider>,
  ));
  await click("Incoming");
  await click("Mark resolved");
  expect(save).toHaveBeenCalledExactlyOnceWith("notes.txt", "header\r\nincoming\r\ntail\r\n", "reviewed");
  await click("Edit full text");
  expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Merged result"]')?.value)
    .toBe("header\nincoming\ntail\n");
  expect(gitApi.conflictView).toHaveBeenCalledOnce();
});

it("keeps a long Perforce configuration highlighted in the merge preview and full editor", async () => {
  const text = `[Library]\n+Authors=${"x".repeat(3000)}\nOrder=Title\n`;
  await act(async () => root.render(
    <TooltipProvider>
      <ConflictTextEditor path="//example/library/catalog.ini" initialText={text} current="Yours" incoming="Theirs" onExternal={external} onSave={save} />
    </TooltipProvider>,
  ));
  for (const whole of [false, true]) {
    if (whole) await click("Edit full text");
    for (let attempt = 0; attempt < 40 && !container.querySelector(".tok-property"); attempt++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
    expect(container.querySelector(".tok-tag")?.textContent).toBe("Library");
    expect([...container.querySelectorAll(".tok-property")].map(node => node.textContent)).toEqual(["+Authors", "Order"]);
    expect(container.querySelector("textarea")?.value).toBe(text);
  }
  await click("Mark resolved");
  expect(save).toHaveBeenCalledWith(text);
});

it("keeps conflict choices and undo history when switching between single and split layouts", async () => {
  await render(); expect(button("Mark resolved").disabled).toBe(true); await click("Side by side"); await render(); expect(button("Side by side").getAttribute("aria-pressed")).toBe("true");
  await click("Current"); expect(button("Mark resolved").disabled).toBe(false); await click("Side by side"); await render();
  await click("Undo"); expect(button("Mark resolved").disabled).toBe(true); await click("Redo"); await click("Mark resolved"); expect(save).toHaveBeenCalledWith("header\nlocal\ntail\n");
});

it("keeps headings and literal marker prefixes when saving both sides", async () => {
  const marked = "title\n<<<<<<< HEAD\nleft\n======= heading\n<<<<<<<literal\n=======\nright\n>>>>>>> next\ntail\n";
  await act(async () => root.render(
    <TooltipProvider>
      <ConflictTextEditor initialText={marked} current="Current" incoming="Incoming" onSave={save} onExternal={external} />
    </TooltipProvider>,
  ));
  expect(button("Mark resolved").disabled).toBe(true);
  await click("Both");
  expect(button("Mark resolved").disabled).toBe(false);
  await click("Mark resolved");
  expect(save).toHaveBeenCalledWith("title\nleft\n======= heading\n<<<<<<<literal\nright\ntail\n");
});

it("keeps full editing results across layout changes and imports external output without saving", async () => {
  external.mockResolvedValue("external result\n"); await render(); await click("Open in merge tool"); expect(save).not.toHaveBeenCalled();
  await click("Edit full text"); await click("Side by side"); await render(); expect(document.body.textContent).toContain("Before edits");
  expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Merged result"]')?.value).toBe("external result\n");
  await click("Side by side"); await render(); await click("Mark resolved"); expect(save).toHaveBeenCalledWith("external result\n");
});

it("accepts consecutive input and an immediate choice without waiting for a timer", async () => {
  await render();
  vi.useFakeTimers();
  try {
    const field = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Current"]')!;
    await changeText(field, "local 1");
    await changeText(field, "local 12");
    expect(field.value).toBe("local 12");
    await click("Undo");
    expect(field.value).toBe("local 1");
    await changeText(field, "local 13");
    expect(button("Redo").disabled).toBe(true);
    await click("Current");
    await click("Mark resolved");
    expect(save).toHaveBeenCalledWith("header\nlocal 13\ntail\n");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps newlines typed at the ends of a gap and a conflict side", async () => {
  await render();
  const header = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Merged result"]')!;
  await changeText(header, "header\n");
  expect(header.value).toBe("header\n");
  const local = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Current"]')!;
  await changeText(local, "local\n");
  expect(local.value).toBe("local\n");
  await click("Current");
  await click("Mark resolved");
  expect(save).toHaveBeenCalledWith("header\n\nlocal\n\ntail\n");
});

it("retains the following editors when a conflict side changes length", async () => {
  await render();
  const current = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Current"]')!;
  const tail = [...container.querySelectorAll("textarea")].at(-1)!;
  current.focus();
  await changeText(current, "longer local");
  expect(document.activeElement).toBe(current);
  expect(tail.isConnected).toBe(true);
  await click("Current");
  await click("Mark resolved");
  expect(save).toHaveBeenCalledWith("header\nlonger local\ntail\n");
});

it("mounts the next conflict across an unobserved group boundary and keeps edits in full text", async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  try {
    const text = Array.from({ length: 100 }, (_, i) =>
      `<<<<<<< local\nlocal ${i}\n=======\nremote ${i}\n>>>>>>> incoming\n`).join("");
    await act(async () => root.render(
      <TooltipProvider>
        <ConflictTextEditor path="sample.txt" initialText={text} current="Current" incoming="Incoming" onExternal={external} />
      </TooltipProvider>,
    ));
    const fields = () => [...container.querySelectorAll<HTMLTextAreaElement>('textarea[aria-label="Current"]')];
    const count = fields().length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(100);
    for (let i = 0; i < count; i++) await click("Next conflict");
    const target = fields().find(field => field.value === `local ${count}`)!;
    expect(target).toBeDefined();
    await changeText(target, "updated");
    await click("Edit full text");
    expect(container.querySelector("textarea")?.value).toBe(text.replace(`local ${count}\n`, "updated\n"));
  } finally {
    vi.unstubAllGlobals();
  }
});
