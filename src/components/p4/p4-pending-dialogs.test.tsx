// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { createRevertRequest, RevertDialog } from "./p4-pending-dialogs";
import type { P4RevertFile } from "@/types/p4";

const added = { change: "42", path: "//depot/new.txt", action: "add", rev: "1" };
const edited = { change: "42", path: "//depot/readme.txt", action: "edit", rev: "2" };
const moved = { change: "42", path: "//depot/renamed.txt", action: "move/add", rev: "3" };

async function open(files: P4RevertFile[], changeId?: string) {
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
  const files = [{ ...added, change: changeId ?? added.change }];
  const dialog = await open(files, changeId);
  expect(dialog.checkbox?.getAttribute("aria-checked")).toBe("false");
  await dialog.submit();
  expect(dialog.confirm).toHaveBeenCalledWith(files, false);
});

it("preserves the reviewed files and explicit deletion choice for a mixed changelist", async () => {
  const dialog = await open([edited, added, moved], "42");
  const label = dialog.button.textContent;
  await act(async () => dialog.checkbox!.click());
  expect(dialog.button.textContent).toBe(label);
  expect(dialog.confirm).not.toHaveBeenCalled();
  await dialog.submit();
  expect(dialog.confirm).toHaveBeenCalledWith([edited, added, moved], true);
});

it("does not offer deletion for edits or moves", async () => {
  const dialog = await open([edited, moved]);
  expect(dialog.checkbox).toBeNull();
  await dialog.submit();
  expect(dialog.confirm).toHaveBeenCalledWith([edited, moved], false);
});
