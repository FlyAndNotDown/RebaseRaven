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
