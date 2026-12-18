// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { P4ChangeDialog, type ChangeDialogRequest } from "@/components/p4/p4-change-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { p4Api } from "@/lib/p4";

const connection = { root: "/workspace", port: "example:1666", user: "alice", client: "main", stream: "" };
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => ({ connection }) }));
vi.mock("@/state/workspace-context", () => ({
  useWorkspaceSelect: (select: (state: unknown) => unknown) => select({ prefs: { diffSplit: false, diffIgnoreWhitespace: false, diffIgnoreLineEndings: false, diffFullContext: false } }),
}));
vi.mock("@/components/p4/p4-diff", () => ({ P4Diff: ({ fileSource }: { fileSource?: { path: string } }) => <div data-testid="diff">{fileSource?.path}</div> }));

let root: Root, container: HTMLDivElement;
const files = [{ path: "//project/main/a.ts", action: "edit" }, { path: "//project/main/b.ts", action: "add" }];
const request = (mode: ChangeDialogRequest["mode"]): ChangeDialogRequest => ({ id: "42", description: "Fix the build", mode });
const fileButton = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("ul button")].find((node) => node.textContent?.trim() === name);
const list = () => document.querySelector("ul");

async function render(mode: ChangeDialogRequest["mode"], shown: typeof files | null | undefined, extra: { openedCount?: number; shelved?: boolean; filesError?: string } = {}) {
  await act(async () => root.render(
    <TooltipProvider>
      <P4ChangeDialog request={request(mode)} openedCount={extra.openedCount ?? shown?.length ?? 0} shelved={extra.shelved}
        files={shown} filesError={extra.filesError} available busy={false} onConfirm={vi.fn(async () => true)} onClose={vi.fn()} />
    </TooltipProvider>,
  ));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  vi.restoreAllMocks();
  vi.spyOn(p4Api, "openedDiff").mockResolvedValue(null as never);
  vi.spyOn(p4Api, "shelfDiff").mockResolvedValue(null as never);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it("lists the opened files of a changelist submit and shows the difference of the picked one", async () => {
  await render("submit", files);
  expect(fileButton("a.ts")).toBeDefined();
  expect(fileButton("b.ts")).toBeDefined();
  expect(p4Api.openedDiff).toHaveBeenLastCalledWith(connection, "//project/main/a.ts", expect.anything());
  await act(async () => fileButton("b.ts")!.click());
  expect(p4Api.openedDiff).toHaveBeenLastCalledWith(connection, "//project/main/b.ts", expect.anything());
  expect(fileButton("b.ts")!.getAttribute("aria-current")).toBe("true");
  expect(p4Api.shelfDiff).not.toHaveBeenCalled();
});

it("compares shelved versions when submitting a shelf", async () => {
  await render("submitShelf", files, { openedCount: 0, shelved: true });
  expect(p4Api.shelfDiff).toHaveBeenLastCalledWith(connection, "//project/main/a.ts", "42", expect.anything());
  expect(p4Api.openedDiff).not.toHaveBeenCalled();
});

it("waits for the shelf before listing, then shows its first file", async () => {
  await render("submitShelf", null, { openedCount: 0, shelved: true });
  expect(list()?.textContent).toContain("Loading");
  expect(p4Api.shelfDiff).not.toHaveBeenCalled();
  await render("submitShelf", files, { openedCount: 0, shelved: true });
  expect(fileButton("a.ts")?.getAttribute("aria-current")).toBe("true");
  expect(p4Api.shelfDiff).toHaveBeenCalledOnce();
});

it("reports a shelf that could not be read", async () => {
  await render("submitShelf", null, { openedCount: 0, shelved: true, filesError: "Shelf is gone" });
  expect(list()?.textContent).toContain("Shelf is gone");
});

it("says so when there are no files to submit", async () => {
  await render("submit", []);
  expect(list()?.textContent).toContain("No files to submit");
  expect(document.querySelector('[data-testid="diff"]')).toBeNull();
  expect(p4Api.openedDiff).not.toHaveBeenCalled();
});

it("keeps editing a description free of the file list", async () => {
  await render("edit", files);
  expect(list()).toBeNull();
  expect(p4Api.openedDiff).not.toHaveBeenCalled();
});
