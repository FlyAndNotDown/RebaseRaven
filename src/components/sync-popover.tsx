import type { ComponentProps, ReactNode } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { ToolbarButton } from "@/components/repository-toolbar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function SyncPopover<Action extends string>({
  action,
  openAction,
  onOpenAction,
  label,
  hint,
  badge,
  icon,
  children,
  disabled,
  onOpenAutoFocus,
}: {
  action: Action;
  openAction: Action | null;
  onOpenAction: (action: Action | null) => void;
  label: string;
  hint: string;
  badge?: number;
  icon: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  onOpenAutoFocus?: ComponentProps<typeof PopoverPrimitive.Content>["onOpenAutoFocus"];
}) {

  const open = openAction === action;
  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => onOpenAction(next ? action : openAction === action ? null : openAction)}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverPrimitive.Trigger asChild>
            <ToolbarButton label={hint} badge={badge} disabled={disabled}>
              {icon}
            </ToolbarButton>
          </PopoverPrimitive.Trigger>
        </TooltipTrigger>
        <TooltipContent className="wrap-anywhere">{hint}</TooltipContent>
      </Tooltip>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          aria-label={label}
          side="bottom"
          align="start"
          sideOffset={6}
          onOpenAutoFocus={onOpenAutoFocus}
          className="z-50 w-64 max-w-64 min-w-0 origin-(--radix-popover-content-transform-origin) rounded-lg bg-popover p-3 text-popover-foreground shadow-md ring-1 ring-foreground/10 data-[side=bottom]:slide-in-from-top-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          onInteractOutside={(event) => {
            const target = event.target;
            if (target instanceof Element && target.closest("[data-slot=dropdown-menu-content]")) {
              event.preventDefault();
            }
          }}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
