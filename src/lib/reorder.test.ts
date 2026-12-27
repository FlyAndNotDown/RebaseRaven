import { expect, it } from "vitest";
import { moveRelative } from "./reorder";

const order = ["first", "second", "third", "last"];

it.each([
  [0, 2, "before", ["second", "first", "third", "last"]],
  [0, 3, "after", ["second", "third", "last", "first"]],
  [3, 0, "before", ["last", "first", "second", "third"]],
  [3, 0, "after", ["first", "last", "second", "third"]],
] as const)("moves item %i relative to %i (%s) without mutating the source", (from, target, place, expected) => {
  const input = order.slice();
  expect(moveRelative(input, from, target, place)).toEqual(expected);
  expect(input).toEqual(order);
});

it("retains the original list for missing, identical or already adjacent targets", () => {
  expect(moveRelative(order, -1, 2, "before")).toBe(order);
  expect(moveRelative(order, 1, -1, "after")).toBe(order);
  expect(moveRelative(order, order.length, 0, "after")).toBe(order);
  expect(moveRelative(order, 0, order.length, "before")).toBe(order);
  expect(moveRelative(order, 1, 1, "after")).toBe(order);
  expect(moveRelative(order, 1, 2, "before")).toBe(order);
  expect(moveRelative(order, 1, 0, "after")).toBe(order);
});
