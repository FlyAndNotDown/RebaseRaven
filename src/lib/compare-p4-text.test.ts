import { expect, it } from "vitest";
import { compareP4Text } from "./compare-p4-text";
import { p4ComparisonDiff, type P4Comparison } from "./p4-comparison";

const short = { kind: "text", path: "note.txt", before: "a\n", after: " a\n" } as const;
const long = { ...short, before: "a".repeat(2048) };
const native = { kind: "diff", diff: p4ComparisonDiff(short) } as const;

it.each<[string, P4Comparison]>([
  ["native", native], ["short text", short], ["worker", long],
])("honors cancellation before a %s comparison", async (_, source) => {
  const controller = new AbortController();
  controller.abort();
  await expect(compareP4Text(source, false, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});

it("passes through native results and respects whitespace settings on both text paths", async () => {
  await expect(compareP4Text(native, true)).resolves.toBe(native.diff);
  await expect(compareP4Text(short, true)).resolves.toEqual(p4ComparisonDiff(short, true));
  await expect(compareP4Text(long, false)).resolves.toEqual(p4ComparisonDiff(long));
});
