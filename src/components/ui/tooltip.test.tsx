// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { pressKey } from "@/test/input"
import { stubResizeObserver } from "@/test/resize-observer"
import { HoverTip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip"

let root: Root
let host: HTMLDivElement
let first: HTMLButtonElement
let second: HTMLButtonElement

function ControlledTip() {
  const [open, setOpen] = useState(false)
  return <Tooltip open={open} onOpenChange={setOpen}>
    <TooltipTrigger>Second</TooltipTrigger>
    <TooltipContent>Edit</TooltipContent>
  </Tooltip>
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  stubResizeObserver()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<TooltipProvider>
    <HoverTip label="Refresh"><button>First</button></HoverTip>
    <ControlledTip />
  </TooltipProvider>))
  first = host.querySelector("button")!
  second = host.querySelector("button:last-child")!
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function pointer(target: Element, type: string, options: PointerEventInit = {}) {
  return act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse", ...options }))
  })
}
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
const tip = () => document.querySelector('[role="tooltip"]')

it("closes on a single exit and lets the next trigger start its own delay", async () => {
  await pointer(first, "pointermove")
  await wait(610)
  expect(tip()?.textContent).toBe("Refresh")
  await pointer(first, "pointerout", { relatedTarget: second })
  await pointer(second, "pointermove")
  await wait(250)
  expect(tip()).toBeNull()
  await wait(360)
  expect(tip()?.textContent).toBe("Edit")
  await pointer(second, "pointerout")
  await wait(250)
  expect(tip()).toBeNull()
})

it("keeps a long hint readable while the pointer moves onto the hint itself", async () => {
  await pointer(first, "pointermove")
  await wait(610)
  const content = tip()!
  await pointer(first, "pointerout", { relatedTarget: document.body })
  await pointer(content, "pointerover", { relatedTarget: document.body })
  await wait(300)
  expect(tip()).toBe(content)
  await pointer(content, "pointerout")
  await wait(250)
  expect(tip()).toBeNull()
})

it("ignores pointer-driven focus restoration but preserves Tab focus and Escape", async () => {
  await pointer(host, "pointerdown", { buttons: 1 })
  await pointer(host, "pointerup")
  await act(async () => first.focus())
  await wait(650)
  expect(document.activeElement).toBe(first)
  expect(tip()).toBeNull()
  await pressKey(first, "Tab")
  await act(async () => second.focus())
  expect(tip()?.textContent).toBe("Edit")
  await pressKey(second, "Escape")
  expect(tip()).toBeNull()
  expect(document.activeElement).toBe(second)
  await act(async () => first.focus())
  expect(tip()).toBeNull()
})

it("does not open over a popup that is already expanded", async () => {
  first.setAttribute("aria-haspopup", "dialog")
  first.setAttribute("aria-expanded", "true")
  await pointer(first, "pointermove")
  await wait(650)
  expect(tip()).toBeNull()
})

it("cancels an upcoming hint when scrolling the list", async () => {
  await pointer(second, "pointermove")
  await act(async () => { host.dispatchEvent(new Event("scroll")) })
  await wait(650)
  expect(tip()).toBeNull()
})

it("does not finish a hover while pressing or dragging", async () => {
  await pointer(first, "pointermove")
  await pointer(first, "pointerdown", { buttons: 1 })
  await wait(650)
  expect(tip()).toBeNull()
  await pointer(first, "pointerout")
  await pointer(second, "pointermove", { buttons: 1 })
  await wait(650)
  expect(tip()).toBeNull()
})

it("dismisses pending and visible hints on window blur", async () => {
  const blur = () => act(async () => { window.dispatchEvent(new Event("blur")) })
  await pointer(first, "pointermove")
  await blur()
  await wait(650)
  expect(tip()).toBeNull()
  await pointer(second, "pointermove")
  await wait(650)
  expect(tip()?.textContent).toBe("Edit")
  await blur()
  expect(tip()).toBeNull()
})
