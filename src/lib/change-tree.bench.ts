import { it } from "vitest";
import { buildChangeTree } from "./change-tree";
import type { FileStatus } from "@/types/git";

const count = 10_000;
const paths = [
  ["one directory", (i: number) => `src/packages/shared/generated/module-${i}.ts`],
  ["many directories", (i: number) => `src/packages/shared/group-${i % 100}/module-${i}.ts`],
] as const;

for (const [layout, path] of paths) {
  // A deterministic permutation keeps input order independent of the host locale.
  const files = Array.from({ length: count }, (_, i): FileStatus => ({
    path: path((i * 7919) % count),
    kind: "modified",
    staged: false,
    oldPath: null,
  }));
  it(`groups and sorts changes in ${layout}`, async ({ bench }) => {
    const { name, latency } = await bench(`${count} changes in ${layout}`, () => {
      if (buildChangeTree(files).count !== count) throw new Error("Incomplete tree");
    }).run();
    console.info(`${name}: median ${latency.p50.toFixed(2)} ms across ${latency.samplesCount} samples`);
  });
}
