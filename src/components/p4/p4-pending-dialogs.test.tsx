// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { createRevertRequest, RevertDialog, type RevertFile } from "./p4-pending-dialogs";

const added = { path: "//depot/new.txt", action: "add" };
const edited = { path: "//depot/readme.txt", action: "edit" };
const moved = { path: "//depot/renamed.txt", action: "move/add" };

async function open(files: RevertFile[], changeId?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
  const confirm = vi.fn().mockResolvedValue(true);
  await act(async () => root.render(
    <RevertDialog request={createRevertRequest(files, changeId)} busy={false} onClose={vi.fn()} onConfirm={confirm} />,
  ));
  const button = document.querySelector<HTMLButtonElement>('[data-variant="destructive"]')!;
  return {
    button,
    confirm,
    checkbox: document.querySelector<HTMLButtonElement>('[role="checkbox"]'),
    submit: () => act(async () => button.click()),
  };
}

it.each([undefined, "default", "42"])("keeps added files by default when reverting %s", async (changeId) => {
  const dialog = await open([added], changeId);
  expect(dialog.checkbox?.getAttribute("aria-checked")).toBe("false");
  await dialog.submit();
  expect(dialog.confirm).toHaveBeenCalledWith([added.path], []);
});

it("only wipes explicit adds after opting in for a mixed changelist", async () => {
  const dialog = await open([
    ...[edited, added, moved].map(file => ({ depotPath: file.path, action: file.action, shelved: false })),
    { depotPath: "//depot/shelf.txt", action: "add", shelved: true },
  ], "42");
  const label = dialog.button.textContent;
  await act(async () => dialog.checkbox!.click());
  expect(dialog.button.textContent).toBe(label);
  expect(dialog.confirm).not.toHaveBeenCalled();
  await dialog.submit();
  expect(dialog.confirm).toHaveBeenCalledWith([edited.path, moved.path], [added.path]);
});

it("does not offer deletion for edits or moves", async () => {
  const dialog = await open([edited, moved]);
  expect(dialog.checkbox).toBeNull();
  await dialog.submit();
  expect(dialog.confirm).toHaveBeenCalledWith([edited.path, moved.path], []);
});
