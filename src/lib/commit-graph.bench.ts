import { it } from "vitest";
import { COMMIT_PAGE } from "@/state/session";
import { updateCommitGraph } from "./commit-graph";

const commits = Array.from({ length: 40_000 }, (_, i) => ({
  id: `c${i}`, parents: i === 39_999 ? [] : [`c${i + 1}`],
}));

it("measures incremental history layout", async ({ bench }) => {
  const { name, latency } = await bench(`Append and lay out ${commits.length} commits in pages of ${COMMIT_PAGE}`, () => {
    let history: typeof commits = [];
    let layout: ReturnType<typeof updateCommitGraph> | undefined;
    for (let start = 0; start < commits.length; start += COMMIT_PAGE) {
      history = history.concat(commits.slice(start, start + COMMIT_PAGE));
      layout = updateCommitGraph(history, layout);
    }
    if (layout?.rows.length !== commits.length) throw new Error("Incomplete graph");
  }).run();
  console.info(`${name}: median ${latency.p50.toFixed(2)} ms across ${latency.samplesCount} samples`);
});

it("measures interleaved branches and pass-through line reuse", async ({ bench }) => {
  const width = 128;
  const count = 4000;
  const branches = Array.from({ length: count }, (_, index) => ({
    id: String(index), parents: index + width < count ? [String(index + width)] : [],
  }));
  const layout = () => {
    let graph = updateCommitGraph(branches.slice(0, COMMIT_PAGE));
    for (let start = COMMIT_PAGE; start < count; start += COMMIT_PAGE) {
      graph = updateCommitGraph(branches.slice(0, start + COMMIT_PAGE), graph);
    }
    return graph;
  };
  const { name, latency } = await bench(`Lay out ${count} commits on ${width} lanes`, layout).run();
  const lines = layout().rows.flatMap(row => row.lines);
  console.info(`${name}: median ${latency.p50.toFixed(2)} ms, ${new Set(lines).size} objects for ${lines.length} lines`);
});
