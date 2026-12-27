import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createStore, useStoreSelector } from "./store";
import { subscribeNativeEvent } from "./native-events";
import { toast } from "sonner";
import { t } from "@/i18n";
import { activityApi, withActivityReservation } from "@/lib/activity";
import { queueProgress, type ProgressEvent } from "./activity-progress";
import type { Activity } from "@/types/git";

const ActivityContext = createContext(createStore<Activity[]>([]));

type ActivityPatch = Partial<Pick<Activity, "label" | "detail" | "progress" | "cancelling">>;

function patchActivities(current: Activity[], getPatch: (item: Activity) => ActivityPatch | undefined) {
  let next = current;
  current.forEach((item, index) => {
    const patch = getPatch(item);
    if (!patch || (Object.keys(patch) as (keyof ActivityPatch)[]).every(key => item[key] === patch[key])) return;
    if (next === current) next = current.slice();
    next[index] = { ...item, ...patch };
  });
  return next;
}
const ActionContext = createContext<ReturnType<typeof useActivityController>["actions"] | null>(null);

function useActivityController(initialOwner: string) {
  const activeTabIdRef = useRef(initialOwner);
  const setActivityOwner = useCallback((id: string) => { activeTabIdRef.current = id; }, []);
  const [activities] = useState(() => createStore<Activity[]>([]));
  const setActivities = useCallback((update: (current: Activity[]) => Activity[]) => {
    activities.set(update(activities.get()));
  }, [activities]);
  const activityStops = useRef(new Map<string, "ready" | "requested">());
  const runActivity = useCallback(
    async <T,>(
      label: string,
      detail: string | undefined,
      fn: (activityId: string) => Promise<T>,
      cancellable = false,
      tabId?: string,
    ) => {
      const id = crypto.randomUUID();
      const owner = tabId ?? activeTabIdRef.current;
      return withActivityReservation(cancellable ? id : null, async () => {
        if (cancellable) activityStops.current.set(id, "ready");
        setActivities((current) => [...current, { id, label, detail, cancellable, tabId: owner }]);
        try {
          return await fn(id);
        } finally {
          activityStops.current.delete(id);
          setActivities((current) => current.filter((item) => item.id !== id));
        }
      });
    },
    [setActivities],
  );

  const beginActivity = useCallback((label: string, detail?: string, progress?: number, tabId?: string) => {
    const id = crypto.randomUUID();
    const owner = tabId ?? activeTabIdRef.current;
    setActivities((current) => [...current, { id, label, detail, progress, tabId: owner }]);
    return id;
  }, [setActivities]);

  const patchActivity = useCallback(
    (id: string, patch: ActivityPatch) => {
      setActivities(current => patchActivities(current, item => item.id === id ? patch : undefined));
    },
    [setActivities],
  );

  const cancelActivity = useCallback(async (id: string) => {
    if (activityStops.current.get(id) !== "ready") return;
    activityStops.current.set(id, "requested");
    patchActivity(id, { cancelling: true });
    const accepted = await activityApi.cancel(id).catch(() => false);
    if (accepted || !activityStops.current.has(id)) return;
    activityStops.current.set(id, "ready");
    patchActivity(id, { cancelling: false });
    toast.warning(t("desktop.activityMeter.cancelUnavailable"));
  }, [patchActivity]);

  const endActivity = useCallback((id: string) => {
    setActivities((current) =>
      current.some((item) => item.id === id) ? current.filter((item) => item.id !== id) : current,
    );
  }, [setActivities]);

  useEffect(() => {
    let frame = 0;
    const latest = new Map<string, ProgressEvent>();
    const flush = () => {
      frame = 0;
      setActivities(current => patchActivities(current, item => {
        const update = latest.get(item.id);
        if (!update) return;
        const progress = update.progress === undefined ? item.progress : update.progress ?? undefined;
        return { detail: update.line, progress };
      }));
      latest.clear();
    };
    const unsubscribe = subscribeNativeEvent<ProgressEvent>("activity-progress", progress => {
      queueProgress(latest, progress);
      if (!frame) frame = requestAnimationFrame(flush);
    });
    return () => {
      unsubscribe();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [setActivities]);

  const actions = useMemo(() => ({runActivity, beginActivity, patchActivity, cancelActivity, endActivity, setActivityOwner}),
    [runActivity, beginActivity, patchActivity, cancelActivity, endActivity, setActivityOwner]);
  return {activities, actions};
}

export function ActivityProvider({initialOwner, children}: {initialOwner: string; children: ReactNode}) {
  const {actions, activities} = useActivityController(initialOwner);
  return <ActionContext.Provider value={actions}><ActivityContext.Provider value={activities}>{children}</ActivityContext.Provider></ActionContext.Provider>;
}

export function useActivityActions() {
  const actions = useContext(ActionContext);
  if (!actions) throw new Error("Activities require an ActivityProvider");
  return actions;
}

export function useActivitySelector<T>(select: (items: readonly Activity[]) => T, equal?: (a: T, b: T) => boolean) {
  return useStoreSelector(useContext(ActivityContext), select, equal);
}

export function useActivity(id: string | null, cancellableOnly = false) {
  return useActivitySelector(items => id === null ? undefined :
    items.find(item => item.id === id && (!cancellableOnly || item.cancellable)));
}

export function useTabActivities(tabId: string) {
  return useActivitySelector(items => items.filter(item => item.tabId === tabId),
    (a, b) => a.length === b.length && a.every((item, index) => item === b[index]));
}
