// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { P4Pending } from "./p4-pending";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import type { P4Changelist } from "@/types/p4";

const calls = vi.hoisted(() => ({
  placeFiles: vi.fn(), placeInNewChange: vi.fn(), submitFiles: vi.fn(), selectFile: vi.fn(), selectChange: vi.fn(),
  createChange: vi.fn(), deleteChange: vi.fn(), revertPaths: vi.fn(), revertUnchanged: vi.fn(), shelveFiles: vi.fn(),
}));

const file = (name: string, status = "edit") => ({
  depotPath: `//project/main/${name}`, localPath: "", action: "edit", rev: "1", shelved: false, binary: false, status, detail: "",
});
const change = (id: string, description: string, files: ReturnType<typeof file>[]): P4Changelist => ({
  status: "pending", shelved: false, id, description, user: "alice", client: "main", time: 0, files,
});
const pending = [
  change("default", "", [file("a.ts"), file("b.ts")]),
  change("121", "Refactor settings", [file("c.ts", "conflict")]),
];

vi.mock("@/state/p4-context", () => {
  const model = () => ({
    ...calls, connection: { root: "/workspace", port: "example:1666", user: "alice", client: "main", stream: "" },
    selectedChange: "default", selectedFile: null, selectedShelved: false, busy: false, description: "", pending, pendingShelves: {},
  });
  return { useP4: model, useP4Pick: model };
});
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ p4PendingExpanded: { "/workspace": ["change:default", "change:121"] } }) }));
vi.mock("@/components/p4/p4-diff", () => ({ P4Diff: () => <div>Diff</div> }));
vi.mock("@/components/p4/p4-stream-work", () => ({ P4StreamDiffDialog: () => null, P4StreamWorkDialog: () => null }));
vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => null,
}));

let root: Root, container: HTMLDivElement;
const row = (name: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === name)!;
const items = () => [...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent?.trim() ?? "");
const item = (label: string) => [...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent?.trim().startsWith(label)) as HTMLElement;

async function rightClick(name: string) {
  await act(async () => { row(name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 2 })); });
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<TooltipProvider><P4Pending /></TooltipProvider>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("offers moving and submitting from the menu of a single opened file", async () => {
  await rightClick("a.ts");
  expect(items()).toEqual(expect.arrayContaining(["Move to changelist", "Submit selected files…"]));
});

it("does not offer submitting a file that still has to be resolved", async () => {
  await rightClick("c.ts");
  // Disabled menu items are not rendered at all in this app.
  expect(items()).toContain("Resolve");
  expect(items()).not.toContain("Submit selected files…");
});

it("asks for a description before submitting the selected files", async () => {
  calls.submitFiles.mockResolvedValue(true);
  await rightClick("a.ts");
  await act(async () => item("Submit selected files").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  const area = dialog.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "Fix the build");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const confirm = [...dialog.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Submit changelist")!;
  await act(async () => confirm.click());
  expect(calls.submitFiles).toHaveBeenCalledExactlyOnceWith(["//project/main/a.ts"], "Fix the build");
});
