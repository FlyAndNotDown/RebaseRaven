// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { fillText, pressKey } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { TooltipProvider } from "./ui/tooltip";
import { WelcomeScreen } from "./welcome-screen";

const openPath = vi.fn();
const recents = [
  { name: "Atlas", path: "/projects/atlas", vcs: "git", lastOpened: 100 },
  { name: "Scenes", path: "/projects/art", vcs: "perforce", lastOpened: 80 },
];
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => ({ openPath }) }));
vi.mock("@/state/workspace-context", () => ({ useWorkspacePick: () => ({ recents }) }));
vi.mock("./lazy-dialogs", () => ({ CloneRepositoryDialog: () => null, InitializeRepositoryDialog: () => null }));

it("filters recent projects by name and path and opens the first match in its original mode", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TooltipProvider><WelcomeScreen /></TooltipProvider>));
    const input = host.querySelector("input")!;
    await fillText(input, "SCENES");
    expect(host.querySelectorAll("li")).toHaveLength(1);
    await pressKey(input, "Escape");
    expect(host.querySelectorAll("li")).toHaveLength(2);
    await fillText(input, "absent");
    await pressKey(input, "Enter");
    await fillText(input, "/art");
    await pressKey(input, "Enter", { isComposing: true });
    expect(openPath).not.toHaveBeenCalled();
    await pressKey(input, "Enter");
    expect(openPath).toHaveBeenCalledExactlyOnceWith("/projects/art", "perforce");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
