import type { Activity } from "@/types/git";

export function ActivityProgress({ activity }: { activity: Activity }) {
  return (
    <span
      role="progressbar"
      aria-label={activity.label}
      aria-valuenow={activity.progress}
      className="flex w-full min-w-0 shrink-0 items-center gap-1.5"
    >
      <ActivityBar activity={activity} />
      {activity.progress != null ? (
        <span className="w-7 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
          {Math.round(activity.progress)}%
        </span>
      ) : null}
    </span>
  );
}

export function ActivityBar({ activity }: { activity: Activity }) {
  const progress = activity.progress;
  return (
    <span className="relative block h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
      {progress != null ? (
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-foreground/75 transition-[width] duration-150"
          style={{ width: `${progress}%` }}
        />
      ) : (
        <span className="activity-indeterminate absolute inset-y-0 left-0 rounded-full bg-foreground/75" />
      )}
    </span>
  );
}
