"use client"

import * as React from "react"
import type { ReactElement, ReactNode } from "react"
import { cn } from "cn"
import { Tooltip as TooltipPrimitive } from "radix-ui"

const TIP_DELAY = 600
const CROSSING_DELAY = 120

// Only the last intended trigger may complete a delayed open. Keep input
// tracking shared so virtualized file lists don't add listeners per row.
const InputContext = React.createContext<{
  request: (id: string, trigger: Element, source: "focus" | "hover") => boolean
  isCurrent: (id: string) => boolean
  disableHoverableContent: boolean
} | null>(null)
const TipContext = React.createContext<{
  id: string
  enter: () => void
  leave: () => void
} | null>(null)

function TooltipProvider({
  delayDuration = TIP_DELAY,
  skipDelayDuration = 0,
  disableHoverableContent = false,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  const keyboard = React.useRef(false)
  const pending = React.useRef<string | null>(null)
  const input = React.useMemo(() => ({
    disableHoverableContent,
    request(id: string, trigger: Element, source: "focus" | "hover") {
      if (source === "focus" && !keyboard.current) return false
      if (trigger.matches('[aria-haspopup][aria-expanded="true"]')) return false
      pending.current = id
      return true
    },
    isCurrent: (id: string) => pending.current === id,
  }), [disableHoverableContent])
  React.useEffect(() => {
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const cancel = () => {
      keyboard.current = false
      pending.current = null
    }
    window.addEventListener("pointerdown", cancel, options)
    window.addEventListener("keydown", event => {
      // Opening or dismissing a dialog can move focus without navigating.
      keyboard.current = event.key === "Tab" || event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End"
      pending.current = null
    }, options)
    window.addEventListener("keyup", () => { keyboard.current = false }, options)
    window.addEventListener("pointercancel", cancel, options)
    window.addEventListener("scroll", () => { pending.current = null }, options)
    window.addEventListener("blur", cancel, { signal: controller.signal })
    document.addEventListener("visibilitychange", cancel, options)
    return () => controller.abort()
  }, [])
  return (
    <InputContext.Provider value={input}>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delayDuration={delayDuration}
        skipDelayDuration={skipDelayDuration}
        {...props}
      />
    </InputContext.Provider>
  )
}

function Tooltip({
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  disableHoverableContent,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const id = React.useId()
  const input = React.useContext(InputContext)!
  const [localOpen, setLocalOpen] = React.useState(defaultOpen)
  const open = controlled ?? localOpen
  const timer = React.useRef<number | undefined>(undefined)
  function change(next: boolean) {
    if (controlled === undefined) setLocalOpen(next)
    onOpenChange?.(next)
  }
  function cancelClose() {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }
  function leave() {
    if (!open || (disableHoverableContent ?? input.disableHoverableContent)) return
    cancelClose()
    timer.current = window.setTimeout(() => change(false), CROSSING_DELAY)
  }
  const dismiss = React.useEffectEvent(() => change(false))
  React.useEffect(() => {
    if (!open) return
    const close = () => dismiss()
    window.addEventListener("pointerdown", close, true)
    window.addEventListener("blur", close)
    window.addEventListener("pointercancel", close)
    document.addEventListener("visibilitychange", close)
    return () => {
      cancelClose()
      window.removeEventListener("pointerdown", close, true)
      window.removeEventListener("blur", close)
      window.removeEventListener("pointercancel", close)
      document.removeEventListener("visibilitychange", close)
    }
  }, [open])

  // Radix normally waits for another pointermove to end a crossing. A single
  // jump or leaving the window may never send it, blocking the next trigger.
  return (
    <TipContext.Provider value={{ id, enter: cancelClose, leave }}>
      <TooltipPrimitive.Root
        data-slot="tooltip"
        {...props}
        disableHoverableContent
        open={open}
        onOpenChange={next => {
          if (next && !input.isCurrent(id)) return
          if (!next && timer.current !== undefined) return
          change(next)
        }}
      />
    </TipContext.Provider>
  )
}

function TooltipTrigger({
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const input = React.useContext(InputContext)!
  const tip = React.useContext(TipContext)!
  return <TooltipPrimitive.Trigger
    data-slot="tooltip-trigger"
    {...props}
    onPointerEnter={event => {
      tip.enter()
      onPointerEnter?.(event)
    }}
    onPointerLeave={event => {
      tip.leave()
      onPointerLeave?.(event)
    }}
    onPointerMove={event => {
      onPointerMove?.(event)
      if (event.defaultPrevented || event.pointerType === "touch") return
      if (event.buttons || !input.request(tip.id, event.currentTarget, "hover")) event.preventDefault()
    }}
    onFocus={event => {
      onFocus?.(event)
      if (!event.defaultPrevented && !input.request(tip.id, event.currentTarget, "focus")) event.preventDefault()
    }}
  />
}

function TooltipContent({
  className,
  side = "bottom",
  sideOffset = 6,
  children,
  onPointerEnter,
  onPointerLeave,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  const tip = React.useContext(TipContext)!
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        side={side}
        sideOffset={sideOffset}
        onPointerEnter={event => {
          tip.enter()
          onPointerEnter?.(event)
        }}
        onPointerLeave={event => {
          tip.leave()
          onPointerLeave?.(event)
        }}
        className={cn(
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow width={12} height={6} className="z-50 fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

function HoverTip({
  label,
  side,
  className,
  children,
}: {
  label?: ReactNode
  side?: "top" | "right" | "bottom" | "left"
  className?: string
  children: ReactElement
}) {
  if (label == null || label === false || label === "") return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side={side}
        align="start"
        className={cn(
          "max-w-sm items-start text-left whitespace-pre-line wrap-break-word",
          className,
        )}
      >
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export { HoverTip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
