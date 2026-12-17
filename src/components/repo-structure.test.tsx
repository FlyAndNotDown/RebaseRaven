// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RepoStructure } from "./repo-structure";

const { snapshot, addWorktree } = vi.hoisted(() => ({
  snapshot: {
    repo: { path: "/sample", headId: "abc", currentBranch: "main" },
    branches: { local: [{ name: "feature", isHead: false }] },
    status: { staged: [], unstaged: [] },
  },
  addWorktree: vi.fn(),
}));
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => ({}) }));
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ snapshot }) }));
vi.mock("@/lib/git", async original => ({
  ...await original<typeof import("@/lib/git")>(),
  gitApi: { listWorktrees: async () => [], listSubmodules: async () => [], addWorktree },
}));

it("requires a new branch choice if the worktree target disappears while the dialog is open", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = () => act(async () => root.render(<TooltipProvider><RepoStructure /></TooltipProvider>));
  try {
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New worktree"]')!.click());
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')!;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(false);
    snapshot.branches.local = [{ name: "another", isHead: false }];
    await render();
    expect(submit.disabled).toBe(true);
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(addWorktree).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
