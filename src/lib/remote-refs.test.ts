import { expect, it } from "vitest";
import { snapshot } from "@/state/snapshot-fixture";
import { removedRemoteViews, renamedRemoteViews } from "./remote-refs";

function refs(remote: string[], local: string[] = []) {
  function branch(name: string, isRemote: boolean) {
    const fullRef = `refs/${isRemote ? "remotes" : "heads"}/${name}`;
    return { name, fullRef, isRemote, isHead: false, upstream: null };
  }
  return {
    ...snapshot().branches, remoteLoaded: true,
    local: local.map(name => branch(name, false)), remote: remote.map(name => branch(name, true)),
  };
}

it("retains watched tracking refs, qualified refs and nested folders without changing sibling remotes", () => {
  const next = renamedRemoteViews(
    "origin", "upstream",
    ["origin/main", "refs/remotes/origin/topic/nested", "origin-other/main", "feature"],
    ["section:remotes", "remote:origin", "remote:origin/topic", "remote:origin-other"],
    refs(["origin/main"], ["feature"]), snapshot({ branches: refs(["upstream/main"]) }),
  );
  expect(next.revs).toEqual(["upstream/main", "refs/remotes/upstream/topic/nested", "origin-other/main", "feature"]);
  expect(next.expanded).toEqual(["section:remotes", "remote:upstream", "remote:upstream/topic", "remote:origin-other"]);
});

it("preserves local names that are ambiguous with a remote and deduplicates rewritten filters", () => {
  const next = renamedRemoteViews(
    "origin", "upstream",
    ["origin/main", "origin", "refs/remotes/origin/main", "upstream/main", "origin/topic", "upstream/topic"], [],
    refs(["origin/main", "origin/topic"], ["origin/main"]), snapshot({ branches: refs(["upstream/main"]) }),
  );
  expect(next.revs).toEqual(["origin/main", "upstream", "refs/remotes/upstream/main", "upstream/main", "upstream/topic"]);
});

it("keeps expanded paths and refs left in place by a nonstandard fetch mapping", () => {
  const previous = refs(["origin/topic/main", "origin/review"]);
  const next = renamedRemoteViews(
    "origin", "backup", ["refs/remotes/origin/topic/main", "origin/review"],
    ["remote:origin", "remote:origin/topic"], previous, snapshot({ branches: previous }),
  );
  expect(next.revs).toEqual(["refs/remotes/origin/topic/main", "origin/review"]);
  expect(next.expanded).toContain("remote:origin");
  expect(next.expanded).toContain("remote:origin/topic");
});

it("removes vanished custom tracking destinations without dropping unrelated refs", () => {
  const previous = refs(["custom/topic", "fork/main"]);
  const next = removedRemoteViews(
    "origin",
    ["refs/remotes/custom/topic", "refs/remotes/fork/main", "refs/heads/origin/main", "refs/tags/origin"],
    null, previous, snapshot({ branches: refs(["fork/main"]) }),
  );
  expect(next.revs).toEqual(["refs/remotes/fork/main", "refs/heads/origin/main", "refs/tags/origin"]);
  expect(next.expanded).toBeNull();
});

it("protects fully qualified local refs when the remote itself is named refs", () => {
  const next = removedRemoteViews(
    "refs", ["refs/heads/main", "refs/tags/main", "refs/remotes/refs/main", "refs"],
    ["remote:refs", "remote:refs-old"], undefined, snapshot({ branches: refs([]) }),
  );
  expect(next.revs).toEqual(["refs/heads/main", "refs/tags/main"]);
  expect(next.expanded).toEqual(["remote:refs-old"]);
});
