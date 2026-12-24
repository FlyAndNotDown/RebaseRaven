// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useBranchDeletion } from "./use-branch-deletion";
import { setLanguagePreference } from "@/i18n";
import type { BranchDeletionOwner } from "@/lib/branch-deletion";

const deleteBranch = vi.hoisted(() => vi.fn());
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ deleteBranch }) }));

it("keeps both confirmations and the optional upstream deletion on the initiating tab", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  const owner = { tabId: "first", repoPath: "/first" };
  const branch = {
    name: "topic", fullRef: "refs/heads/topic", isHead: false, isRemote: false,
    upstream: "origin/topic", upstreamRef: "refs/remotes/origin/topic",
  };
  const complete = vi.fn();
  function Harness({ tab }: { tab: BranchDeletionOwner }) {
    const { requestDelete, dialog } = useBranchDeletion(tab, complete);
    return <><button onClick={() => requestDelete(branch)}>Start</button>{dialog}</>;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  const confirm = () => document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button');
  deleteBranch.mockResolvedValueOnce("unmerged").mockResolvedValue(true);
  try {
    await act(async () => root.render(<Harness tab={owner} />));
    await act(async () => host.querySelector("button")!.click());
    await act(async () => root.render(<Harness tab={{ tabId: "second", repoPath: "/second" }} />));
    await act(async () => [...confirm()].find(b => b.textContent === "Delete")!.click());
    expect(deleteBranch.mock.calls).toEqual([[branch.fullRef, false, owner]]);
    await act(async () => [...confirm()].find(b => b.textContent?.toLowerCase().includes("anyway"))!.click());
    expect(deleteBranch.mock.calls.slice(1)).toEqual([[branch.fullRef, true, owner], [branch.upstreamRef, false, owner]]);
    expect(complete).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});
