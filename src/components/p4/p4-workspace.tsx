import { workspacePane } from "@/components/workspace-pane";
import { t, useTranslation } from "@/i18n";
import { Suspense } from "react";
import { WorkspaceSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { useWorkspacePick } from "@/state/workspace-context";
import { useP4Pick } from "@/state/p4-context";

const P4Shelves = workspacePane(() => import("@/components/p4/p4-shelves").then(module => module.P4Shelves));
const P4Files = workspacePane(() => import("@/components/p4/p4-files").then((module) => module.P4Files));
const P4Pending = workspacePane(() => import("@/components/p4/p4-pending").then((module) => module.P4Pending));
const P4Submitted = workspacePane(() => import("@/components/p4/p4-submitted").then((module) => module.P4Submitted));

export function P4Workspace() {
  useTranslation();
  const { view, error, connection, reconnect } = useP4Pick(["view", "error", "connection", "reconnect"]);
  const { setOpenPanel } = useWorkspacePick(["setOpenPanel"]);

  if (!connection && !error) return <WorkspaceSkeleton />;

  if (!connection) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-sm text-center">
          <p role={error ? "alert" : undefined} className="text-sm text-muted-foreground">
            {error || t("p4.thisWorkspaceIsNotConnected")}
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Button type="button" onClick={() => setOpenPanel("settings")}>{t("p4.settings")}</Button>
            <Button type="button" variant="outline" onClick={reconnect}>{t("p4.tryAgain")}</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div key={JSON.stringify(connection)} className="flex h-full min-h-0 flex-col">
      <Suspense fallback={<WorkspaceSkeleton />}>
        {view === "shelves" ? <P4Shelves /> : view === "submitted" ? <P4Submitted /> : view === "workspace" ? <P4Files /> : <P4Pending />}
      </Suspense>
    </div>
  );
}
