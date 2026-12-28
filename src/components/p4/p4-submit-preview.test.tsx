// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { P4ChangeDialog } from "@/components/p4/p4-change-dialog";
import { P4SubmitPreview } from "@/components/p4/p4-submit-preview";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { p4Api } from "@/lib/p4";
import { stubResizeObserver } from "@/test/resize-observer";

const connection = { root: "/workspace", port: "example:1666", user: "alice", client: "main", stream: "" };
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => ({ connection }) }));
vi.mock("@/state/workspace-context", () => ({ useWorkspaceSelect: (select: (state: unknown) => unknown) =>
  select({ prefs: { diffIgnoreWhitespace: false } }),
}));
vi.mock("@/components/p4/p4-diff", () => ({ P4Diff: ({ fileSource }: { fileSource: { path: string } }) =>
  <div data-preview={fileSource.path} />,
}));

it.each(["submit", "submitShelf"] as const)("previews the selected file without changing the reviewed paths for %s", async mode => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  stubResizeObserver();
  const shelved = mode === "submitShelf";
  const files = ["//depot/main/a.ts", "//depot/main/b.ts"].map(depotPath => ({
    depotPath, localPath: "", action: "edit", rev: "1", shelved, binary: false, status: "", detail: "",
  }));
  const openedDiff = vi.spyOn(p4Api, "openedDiff").mockResolvedValue({ unavailable: "missing" });
  const shelfDiff = vi.spyOn(p4Api, "shelfDiff").mockResolvedValue({
    path: files[0].depotPath, oldPath: null, binary: false, truncated: false, lines: [],
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <TooltipProvider>
        <P4ChangeDialog request={{ id: "42", description: "Review changes", mode }}
          source={{ files, stream: false }} openedCount={shelved ? 0 : files.length} shelved={shelved}
          available busy={false} onClose={vi.fn()} onConfirm={vi.fn(async () => true)}
          renderPreview={path => <P4SubmitPreview path={path} changeId="42" shelved={shelved} />} />
      </TooltipProvider>,
    ));
    expect(document.querySelector("[data-preview]")?.getAttribute("data-preview")).toBe(files[0].depotPath);
    const second = document.querySelector<HTMLButtonElement>(`button[title="${files[1].depotPath}"]`)!;
    await act(async () => second.click());
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(document.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(3);
    if (shelved) {
      expect(shelfDiff).toHaveBeenLastCalledWith(connection, files[1].depotPath, "42", false, expect.any(AbortSignal));
      expect(openedDiff).not.toHaveBeenCalled();
    } else {
      expect(openedDiff).toHaveBeenLastCalledWith(connection, files[1].depotPath, false, expect.any(AbortSignal));
      expect(shelfDiff).not.toHaveBeenCalled();
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
