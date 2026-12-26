import { expect, it } from "vitest";
import { recentRepositories } from "./recent-repositories";

it("keeps a client name separate from Git labels at the same root", () => {
  const items = recentRepositories([
    { path: "/work/repo", name: "repo", vcs: "git", lastOpened: 3 },
    { path: "/work/repo", name: "shared-client", vcs: "perforce", lastOpened: 2 },
    { path: "/other/repo", name: "repo", vcs: "git", lastOpened: 1 },
  ]);
  expect(items.map(item => item.label)).toEqual(["repo (work)", "shared-client", "repo (other)"]);
  expect(items.map(item => item.openAs)).toEqual(["git", "perforce", "git"]);
  expect(new Set(items.map(item => item.id)).size).toBe(3);
});

it("preserves native paths and lets opening detect a legacy repository", () => {
  const original = { path: "/work/repo/", name: "repo", lastOpened: 5 };
  const [item] = recentRepositories([original]);
  expect(item).toMatchObject({ ...original, label: "repo", vcs: "git", openAs: undefined });
  expect(original).not.toHaveProperty("id");
});
