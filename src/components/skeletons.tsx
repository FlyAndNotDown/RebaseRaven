import { t, useTranslation } from "@/i18n";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const diffWidths = [
  "w-4/5",
  "w-2/3",
  "w-1/2",
  "w-3/4",
  "w-2/5",
  "w-11/12",
  "w-3/5",
  "w-1/3",
  "w-2/3",
  "w-1/2",
  "w-3/4",
  "w-2/5",
];

export function HistorySkeleton({
  rows = 12,
  label = t("desktop.skeletons.loading_history"),
  fill = false,
}: {
  rows?: number;
  label?: string;
  /** Cover the whole list, instead of a short block at the top. */
  fill?: boolean;
}) {
  useTranslation();
  return (
    <div
      data-loading-placeholder="" role="status"
      aria-label={label}
      className={cn("@container", fill ? "absolute inset-0 overflow-hidden pe-4" : "w-full", !fill && rows > 1 && "py-1")}
    >
      {Array.from({ length: fill ? 80 : rows }, (_, index) => (
        <div key={index} className="flex h-8 w-full items-center gap-2 px-2">
          <Skeleton className="h-3 w-4 shrink-0 rounded-full" />
          <Skeleton className="h-3 min-w-0 flex-1" />
          <div className="hidden w-28 shrink-0 items-center gap-1.5 @xs:flex">
            <Skeleton className="size-4 rounded-full" />
            <Skeleton className="h-3 w-14" />
          </div>
          <Skeleton className="hidden h-3 w-[7.25rem] shrink-0 @md:block" />
        </div>
      ))}
    </div>
  );
}

const branchRowWidths = ["w-3/5", "w-2/5", "w-4/5", "w-1/2", "w-2/3"];

/** Placeholder for the history branch column until branches, tags, and worktrees arrive together. */
export function BranchSidebarSkeleton() {
  useTranslation();
  const sections = [5, 4, 3, 2, 5, 4, 3];
  return (
    <div data-loading-placeholder="" role="status" aria-label={t("desktop.skeletons.loading_branches")} className="absolute inset-0 overflow-hidden py-1">
      {sections.map((rows, section) => (
        <div key={section}>
          <div className="flex h-7 items-center px-2">
            <Skeleton className="h-2.5 w-14" />
          </div>
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="flex h-7 items-center gap-2 pr-2 pl-7">
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
              <Skeleton className={cn("h-3", branchRowWidths[(section + index) % branchRowWidths.length])} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const fileWidths = ["w-2/5", "w-1/2", "w-1/3", "w-3/5", "w-2/5", "w-1/4"];

// Stay in the list's flex slot so headers and expanded roots remain interactive.
export function FileTreeSkeleton({
  depth = 0,
  label = t("desktop.skeletons.searching_files"),
}: {
  depth?: number;
  label?: string;
}) {
  useTranslation();
  return (
    <div data-loading-placeholder="" role="status" aria-label={label} className="min-h-0 flex-1 overflow-hidden">
      {Array.from({ length: 80 }, (_, index) => (
        <div key={index} className="flex h-7 items-center gap-1.5 pr-2" style={{ paddingLeft: 8 + (depth + index % 4) * 12 }}>
          <Skeleton className="size-3.5 shrink-0 rounded-sm" />
          <Skeleton className="size-3.5 shrink-0 rounded-sm" />
          <Skeleton className={cn("h-3", fileWidths[index % fileWidths.length])} />
        </div>
      ))}
    </div>
  );
}

function FileRows({ count = 80 }: { count?: number }) {
  return Array.from({ length: count }, (_, index) => (
    <div key={index} className="flex h-6 items-center gap-2 px-2">
      <Skeleton className="size-3.5 shrink-0 rounded-sm" />
      <Skeleton className={cn("h-3", fileWidths[index % fileWidths.length])} />
    </div>
  ));
}

export function FileRowsSkeleton({
  label = t("desktop.skeletons.loading_files"),
  className,
}: {
  label?: string;
  className?: string;
}) {
  useTranslation();
  return (
    <div data-loading-placeholder="" role="status" aria-label={label} className={cn("min-h-0 flex-1 overflow-hidden p-1", className)}>
      <FileRows />
    </div>
  );
}

export function CommitFilesSkeleton() {
  useTranslation();
  return (
    <div data-loading-placeholder="" role="status" aria-label={t("desktop.skeletons.loading_files")} className="absolute inset-0 flex flex-col overflow-hidden">
      <div className="shrink-0 space-y-2 px-3 py-2">
        <Skeleton className="h-4 w-2/3" />
        <div className="flex items-center gap-2">
          <Skeleton className="size-4 rounded-full" />
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-14" />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden border-t p-1">
        <FileRows />
      </div>
    </div>
  );
}

export function DiffSkeleton({
  label = t("desktop.skeletons.loading_diff"),
  status = true,
  fill = false,
}: {
  label?: string;
  status?: boolean;
  /** Cover the whole pane instead of a short block at the top. */
  fill?: boolean;
}) {
  useTranslation();
  const widths = fill ? Array.from({ length: 80 }, (_, index) => diffWidths[index % diffWidths.length]) : diffWidths;
  const rows = widths.map((width, index) => (
    <div
      key={index}
      className="grid h-5 w-full grid-cols-[3rem_1.25rem_minmax(0,1fr)] items-center px-2"
    >
      <Skeleton className="ml-auto h-2.5 w-4" />
      <span />
      <Skeleton className={cn("h-2.5", width)} />
    </div>
  ));
  if (fill) {
    return (
      <div
        data-loading-placeholder="" role={status ? "status" : undefined}
        aria-label={status ? label : undefined}
        className="absolute inset-0 overflow-hidden py-2"
      >
        {rows}
      </div>
    );
  }
  return (
    <div data-loading-placeholder="" role={status ? "status" : undefined} aria-label={status ? label : undefined} className="py-2">
      {rows}
    </div>
  );
}

export function WorkspaceSkeleton() {
  useTranslation();
  return (
    <div data-loading-placeholder="" role="status" aria-label={t("desktop.skeletons.opening_repository")} className="flex h-full min-h-0 overflow-hidden">
      <div className="flex w-[36%] min-w-56 flex-col border-r">
        <div className="min-h-0 flex-1 overflow-hidden p-1">
          <Skeleton className="mx-2 my-2 h-3 w-16" />
          <FileRows count={7} />
          <Skeleton className="mx-2 mt-4 mb-2 h-3 w-14" />
          <FileRows count={1} />
        </div>
        <div className="space-y-2 border-t p-3">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-8 w-24" />
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center border-b px-3">
          <Skeleton className="h-3 w-48" />
        </div>
        <div className="relative min-h-0 flex-1">
          <DiffSkeleton status={false} fill />
        </div>
      </div>
    </div>
  );
}
