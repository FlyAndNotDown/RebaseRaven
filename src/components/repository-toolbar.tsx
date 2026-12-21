import type { ComponentProps, ReactNode } from "react";
import { ChevronDownIcon, GitBranchIcon, GitCommitHorizontalIcon, MonitorIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const refIcons = { branch: GitBranchIcon, commit: GitCommitHorizontalIcon, workspace: MonitorIcon };

export function RepositoryRefButton({
  kind, children, className, ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "size"> & { kind: keyof typeof refIcons }) {
  const Icon = refIcons[kind];
  return (
    <Button {...props} variant="outline" size="sm"
      className={cn("min-w-0 max-w-64 shrink gap-2 px-2 font-mono text-xs lg:max-w-72", className)}>
      <Icon className="text-foreground/70" />
      <span className="min-w-0 truncate">{children}</span>
      {kind !== "workspace" && <ChevronDownIcon className="size-3.5 text-foreground/60" />}
    </Button>
  );
}

export function RepositoryActions({ children }: { children: ReactNode }) {
  return (
    <div className="repository-action-group flex h-7 shrink-0 items-center rounded-lg border border-input bg-foreground/[.035]">
      {children}
    </div>
  );
}

export function RepositoryTools({ children }: { children: ReactNode }) {
  return (
    <div className="ml-auto flex h-7 shrink-0 gap-1 [&_button]:w-9 [&_button]:rounded-md">
      {children}
    </div>
  );
}

type ToolbarButtonProps = ComponentProps<typeof Button> & { label: string; badge?: number };

export function ToolbarButton({ label, badge, children, className, ...props }: ToolbarButtonProps) {
  const showBadge = badge != null && badge > 0;
  const capped = showBadge && badge > 99;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn(
        "relative h-full w-10 rounded-none border-0 text-foreground/80 hover:bg-foreground/8 aria-expanded:bg-foreground/10 dark:hover:bg-foreground/10",
        className,
      )}
      aria-label={label}
      {...props}
    >
      {children}
      {showBadge && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-0.5 right-0.5 min-w-3 rounded-full bg-primary text-center font-semibold text-primary-foreground tabular-nums ring-1 ring-background",
            capped ? "px-px text-[8px] leading-2.5 tracking-tighter" : "px-0.5 text-[9px] leading-3 tracking-tight",
          )}
        >
          {capped ? "99+" : badge}
        </span>
      )}
    </Button>
  );
}

export function ToolbarAction(props: ToolbarButtonProps) {
  return <HoverTip label={props.label}><ToolbarButton {...props} /></HoverTip>;
}
