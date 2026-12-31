// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { stubResizeObserver } from "@/test/resize-observer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { P4Pending } from "./p4-pending";

const file = { depotPath: "//depot/main/camera.ts", action: "edit", rev: "3", status: "", detail: "", shelved: false };
const session = {
  busy: false, connection: { root: "/workspace" }, pendingShelves: {},
  selectedChange: "default", description: "Adjust camera tracking", submitChange: vi.fn(),
  pending: [
    { id: "default", description: "", files: [], shelved: false },
    { id: "42", description: "Adjust camera tracking", files: [file], shelved: false },
  ],
};
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => session }));
vi.mock("@/state/workspace-context", () => ({ useWorkspacePick: () => ({ p4PendingExpanded: {} }) }));
vi.mock("./p4-diff", () => ({ P4Diff: () => null }));

it("opens a review for the active nonempty changelist without submitting it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = () => act(async () => root.render(<TooltipProvider><P4Pending /></TooltipProvider>));
  const submit = () => [...host.querySelectorAll("button")].find(button => button.textContent.startsWith("Submit "));
  try {
    await render();
    expect(submit()).toBeUndefined();
    session.selectedChange = "42";
    session.busy = true;
    await render();
    expect(submit()?.disabled).toBe(true);
    session.busy = false;
    await render();
    expect(submit()?.textContent).toBe("Submit #42…");
    await act(async () => submit()!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("textarea")?.value).toBe(session.description);
    expect(dialog.textContent).toContain("camera.ts");
    expect(session.submitChange).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
