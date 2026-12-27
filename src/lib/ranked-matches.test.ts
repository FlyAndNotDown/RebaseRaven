import { expect, it, vi } from "vitest";
import { rankedMatches } from "./ranked-matches";

it("matches a stable full sort with early ties, exclusions and late winners", () => {
  const items = Array.from({ length: 2_000 }, (_, id) => ({ id, rank: (id * 37) % 71 }));
  items.push({ id: items.length, rank: -1 });
  const eligible = items.filter(item => item.id % 3 !== 0);
  const ordered = [...eligible].sort((a, b) => a.rank - b.rank);
  for (const limit of [1, 2, 10, 60, 80, 100, items.length]) {
    const actual = rankedMatches(items, limit,
      item => item.id % 3 === 0 ? null : item,
      (a, b) => a.rank - b.rank,
    );
    expect(actual).toEqual(ordered.slice(0, limit));
  }
  expect(items[0].id).toBe(0);
});

it("skips disabled searches and allows falsy matches", () => {
  const match = vi.fn((n: number) => n >= 0 ? n : null);
  const compare = (a: number, b: number) => a - b;
  for (const limit of [0, -1]) expect(rankedMatches([1, 2], limit, match, compare)).toEqual([]);
  expect(match).not.toHaveBeenCalled();
  expect(rankedMatches([-1, -2], 3, match, compare)).toEqual([]);
  expect(rankedMatches([5, -1, 0, 4], 2, match, compare)).toEqual([0, 4]);
});
