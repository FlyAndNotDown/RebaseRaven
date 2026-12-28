import { describe, expect, it } from "vitest";
import { joinRoot, nestSearchNodes, rootFolderName, trimRootSeparators, type SearchNode } from "@/lib/file-search";

function names(nodes: SearchNode[] | undefined) {
  return (nodes ?? []).map((node) => node.relative.split("/").pop());
}

describe("nestSearchNodes", () => {
  it("keeps files and explicit folders reachable across repeated separators", () => {
    const tree = nestSearchNodes([
      { relative: "//src///nested//first.ts/", dir: false, ignored: true },
      { relative: "src//nested/", dir: true, ignored: false },
      { relative: "src/nested/second.ts", dir: false },
    ]);
    expect(tree.open).toEqual(["src", "src/nested"]);
    expect(tree.entries.src).toEqual([{ relative: "src/nested", dir: true, ignored: false }]);
    expect(names(tree.entries["src/nested"])).toEqual(["first.ts", "second.ts"]);
    expect(tree.entries["src/nested"][0]).toMatchObject({ relative: "src/nested/first.ts", ignored: true });
    expect(Object.keys(tree.entries)).toEqual(["", "src", "src/nested"]);
  });

  it("skips traversal segments without excluding literal dots in names", () => {
    const tree = nestSearchNodes([
      { relative: "///", dir: true },
      { relative: "../outside", dir: false },
      { relative: "nested///../hidden", dir: false },
      { relative: "nested/..", dir: true },
      { relative: "safe../a..b", dir: false },
    ]);
    expect(tree.open).toEqual(["safe.."]);
    expect(names(tree.entries[""])).toEqual(["safe.."]);
    expect(names(tree.entries["safe.."])).toEqual(["a..b"]);
  });

  it("keeps a literal backslash distinct from a directory separator", () => {
    const tree = nestSearchNodes([
      { relative: "dir\\file.txt", dir: false },
      { relative: "dir/file.txt", dir: false },
    ]);
    expect(names(tree.entries[""])).toEqual(["dir", "dir\\file.txt"]);
    expect(tree.entries.dir[0].relative).toBe("dir/file.txt");
    expect(joinRoot("/work/repo\\", "dir\\file.txt")).toBe("/work/repo\\/dir\\file.txt");
  });

  it("shows a matching file under its parent folders and expands those folders", () => {
    const tree = nestSearchNodes([
      { relative: "client/src/notes.bat", dir: false, status: "current", detail: "Up to date" },
    ]);
    expect(names(tree.entries[""])).toEqual(["client"]);
    expect(names(tree.entries.client)).toEqual(["src"]);
    expect(names(tree.entries["client/src"])).toEqual(["notes.bat"]);
    expect(tree.entries["client/src"]?.[0]?.dir).toBe(false);
    expect(tree.open).toEqual(["client", "client/src"]);
  });

  it("keeps a matching folder collapsed until it has matching children", () => {
    const tree = nestSearchNodes([{ relative: ".cache", dir: true }]);
    expect(tree.entries[""]?.[0]).toMatchObject({ relative: ".cache", dir: true });
    expect(tree.open).toEqual([]);
  });

  it("opens a matching folder when a file inside it also matches", () => {
    const tree = nestSearchNodes([
      { relative: "src", dir: true },
      { relative: "src/app.ts", dir: false },
    ]);
    expect(names(tree.entries[""])).toEqual(["src"]);
    expect(names(tree.entries.src)).toEqual(["app.ts"]);
    expect(tree.open).toEqual(["src"]);
  });

  it("preserves native ignore matches for files and explicit parent folders", () => {
    const tree = nestSearchNodes([
      { relative: "cache/output.tmp", dir: false, ignored: true },
      { relative: "cache", dir: true, ignored: true },
      { relative: "cache/keep.txt", dir: false, ignored: false },
    ]);
    expect(tree.entries[""][0].ignored).toBe(true);
    expect(tree.entries.cache.find(node => node.relative.endsWith("output.tmp"))?.ignored).toBe(true);
    expect(tree.entries.cache.find(node => node.relative.endsWith("keep.txt"))?.ignored).toBe(false);
  });

  it("keeps explicit folder metadata when siblings share an expanded ancestor", () => {
    const tree = nestSearchNodes([
      { relative: "vendor/tool", dir: true, kind: "submodule" },
      { relative: "vendor/tool/media.bin", dir: false, kind: "lfs" },
      { relative: "vendor/other/lib/docs.txt", dir: false },
      { relative: "vendor/tool/media.bin", dir: false, kind: "lfs", status: "edit" },
      { relative: "vendor/tool", dir: true, ignored: false },
    ]);
    expect(tree.open).toEqual(["vendor", "vendor/tool", "vendor/other", "vendor/other/lib"]);
    expect(tree.entries.vendor.find(node => node.relative === "vendor/tool"))
      .toMatchObject({ kind: "submodule", ignored: false });
    expect(tree.entries["vendor/tool"]).toMatchObject([{ kind: "lfs", status: "edit" }]);
  });

  it("retains search hits under directories named like object properties", () => {
    const folders = ["__proto__", "constructor", "toString"];
    const tree = nestSearchNodes(folders.map(name => ({ relative: name + "/note.md", dir: false })));
    expect(tree.open).toEqual(folders);
    for (const name of folders) expect(names(tree.entries[name])).toEqual(["note.md"]);
  });

  it("lists folders before files", () => {
    const tree = nestSearchNodes([
      { relative: "zeta.txt", dir: false },
      { relative: "alpha", dir: true },
    ]);
    expect(names(tree.entries[""])).toEqual(["alpha", "zeta.txt"]);
  });

  it("sorts matching files without case and keeps lexical number ordering", () => {
    const tree = nestSearchNodes([
      { relative: "src/item2.txt", dir: false },
      { relative: "src/beta.txt", dir: false },
      { relative: "src/item10.txt", dir: false },
      { relative: "src/ALPHA.txt", dir: false },
      { relative: "src/alpha.txt", dir: false },
    ]);
    expect(names(tree.entries.src)).toEqual([
      "ALPHA.txt",
      "alpha.txt",
      "beta.txt",
      "item10.txt",
      "item2.txt",
    ]);
  });
});

describe("joinRoot", () => {
  it("uses the final folder name across native and mixed Windows separators", () => {
    expect(rootFolderName("C:\\work/mixed\\topic\\")).toBe("topic");
    expect(rootFolderName("\\\\share\\work\\topic//")).toBe("topic");
    expect(trimRootSeparators("D:/work\\topic/\\")).toBe("D:/work\\topic");
  });

  it("preserves trailing backslashes in POSIX folder names", () => {
    expect(trimRootSeparators("/work/name\\")).toBe("/work/name\\");
    expect(rootFolderName("/work/name\\///")).toBe("name\\");
    expect(rootFolderName("/")).toBe("");
  });

  it("joins a Windows workspace root with a relative filter path", () => {
    expect(joinRoot("E:\\work\\client", "src/app.ts")).toBe("E:\\work\\client\\src\\app.ts");
    expect(joinRoot("E:\\work\\client", "")).toBe("E:\\work\\client");
    expect(joinRoot("\\\\share\\root\\", "src/lib/app.ts")).toBe("\\\\share\\root\\src\\lib\\app.ts");
  });

  it("keeps the leading separator and literal backslashes at a POSIX root", () => {
    expect(joinRoot("/", "src/file\\name")).toBe("/src/file\\name");
    expect(joinRoot("/work/example///", "nested/app.ts")).toBe("/work/example/nested/app.ts");
  });
});
