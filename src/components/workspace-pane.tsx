import { useEffect, useState, type ComponentType } from "react";
import { WorkspaceSkeleton } from "@/components/skeletons";

/** Keep the existing skeleton until the requested module is ready. Publishing
 * it directly avoids a Suspense retry delay on the first visit to each pane. */
export function workspacePane(load: () => Promise<ComponentType>) {
  let ready: ComponentType | undefined;
  let pending: Promise<ComponentType> | undefined;

  return function WorkspacePane() {
    const [View, setView] = useState(() => ready);
    useEffect(() => {
      if (View) return;
      let active = true;
      pending ??= load().then(component => {
        ready = component;
        return component;
      });
      const request = pending;
      void request.then(component => {
        if (active) setView(() => component);
      }, error => {
        if (pending === request) pending = undefined;
        if (active) setView(() => { throw error; });
      });
      return () => { active = false; };
    }, [View]);

    return View ? <View /> : <WorkspaceSkeleton />;
  };
}
