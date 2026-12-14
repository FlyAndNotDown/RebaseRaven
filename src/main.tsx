import { WorkspaceNavigationProvider } from "@/state/workspace-navigation";
import { WorkspaceProvider } from "@/state/workspace-context";
import React from "react";
import { P4TreeCacheProvider } from "@/components/p4/p4-tree-cache";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { GitProvider } from "@/state/git-context";
import { P4DialogHost } from "@/components/p4/p4-dialog-host";
import { P4Provider } from "@/state/p4-context";
import { isWebViewShortcut } from "@/lib/shortcuts";
import "./index.css";
import "@/i18n";

// Keys the WebView would act on itself. F5 and F7 are handled by the command
// center, which needs to see them first.
document.addEventListener(
  "keydown",
  (event) => {
    if (isWebViewShortcut(event)) event.preventDefault();
  },
  true,
);

// Runs on the way back up, after the app's own menus have opened. Preventing
// the default earlier makes those menus treat the event as already handled.
// Editable fields keep the native cut, copy, and paste menu.
document.addEventListener("contextmenu", (event) => {
  const node = event.target instanceof Node ? event.target : null;
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  if (element?.closest("input, textarea, select, [contenteditable='true']")) return;
  event.preventDefault();
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <TooltipProvider>
        <WorkspaceProvider>
          <GitProvider>
            <WorkspaceNavigationProvider>
              <P4Provider>
                <P4TreeCacheProvider><App /></P4TreeCacheProvider>
                <Toaster position="bottom-right" />
                <P4DialogHost />
              </P4Provider>
            </WorkspaceNavigationProvider>
          </GitProvider>
        </WorkspaceProvider>
      </TooltipProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
