import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dirsToReload, relativeToRepo, touchesFile } from "./repo-paths";

const repo = "C:\\work\\Repo";

beforeEach(() => vi.stubGlobal("navigator", { userAgent: "Windows" }));
afterEach(() => vi.unstubAllGlobals());

describe("relativeToRepo", () => {
  it("maps paths inside the repo and rejects the rest", () => {
    const relative = relativeToRepo(repo);
    expect(relative("c:/work/repo/Src/A.ts")).toBe("src/a.ts");
    expect(relative("C:\\work\\Repo\\Src\\A.ts")).toBe("src/a.ts");
    expect(relative("\\\\?\\C:\\work\\Repo\\Src\\A.ts")).toBe("src/a.ts");
    expect(relative("C:\\work\\Repo")).toBe("");
    expect(relative("C:\\work\\RepoOther\\a.ts")).toBeNull();
  });

  it("rejects empty roots and parent segments without rejecting literal dots", () => {
    expect(relativeToRepo("", false)("/src")).toBeNull();
    expect(relativeToRepo("C:\\repo\\..\\other", true)("C:\\repo\\..\\other\\file")).toBeNull();
    expect(relativeToRepo(repo, true)("C:/work/repo/src/../outside")).toBeNull();
    expect(relativeToRepo("/work", false)("/work/..")).toBeNull();
    expect(relativeToRepo("/work", false)("/work/docs/a..b")).toBe("docs/a..b");
    expect(relativeToRepo("/work", false)("/work/a\\..\\b")).toBe("a\\..\\b");
  });

  it("keeps POSIX backslashes as file-name characters and respects case", () => {
    vi.stubGlobal("navigator", { userAgent: "Linux" });
    const relative = relativeToRepo("/work/Repo");
    expect(relative("/work/Repo/src/a\\b.ts")).toBe("src/a\\b.ts");
    expect(relative("/work/repo/src/a.ts")).toBeNull();
    expect(relativeToRepo("/")("/file.txt")).toBe("file.txt");
    expect(touchesFile("/work/Repo", ["/work/Repo/.git/HEAD"], "src/a\\b.ts")).toBe(true);
  });
});

describe("dirsToReload", () => {
  const loaded = ["", "Src", "Src/Nested"];

  it("reloads only the expanded parent of each changed path", () => {
    expect(dirsToReload(repo, ["C:\\work\\Repo\\Src\\new.ts"], loaded)).toEqual(["Src"]);
    expect(dirsToReload(repo, ["C:\\work\\Repo\\top.txt"], loaded)).toEqual([""]);
    expect(dirsToReload(repo, ["C:\\work\\Repo\\Collapsed\\x.ts"], loaded)).toEqual([]);
  });

  it("ignores .git internals and reloads everything when the watcher overflowed", () => {
    expect(dirsToReload(repo, ["C:\\work\\Repo\\.git\\index"], loaded)).toEqual([]);
    expect(dirsToReload(repo, null, loaded)).toEqual(loaded);
  });

  it("invalidates the loaded subtree when a directory is replaced", () => {
    const expanded = [...loaded, "Src2", "Other"];
    expect(dirsToReload(repo, ["C:/work/repo/src"], expanded)).toEqual(loaded);
    expect(dirsToReload(repo, [repo], expanded)).toEqual(expanded);
    expect(dirsToReload(repo, ["C:/work/repository/src"], expanded)).toEqual([]);
  });

  it("refreshes a search listing even when none of its ancestors were browsed", () => {
    const searched = ["", "Src/Nested/Inner", "Src/Nested2", "Src2/Nested"];
    expect(dirsToReload(repo, ["C:/work/repo/src/nested"], searched)).toEqual(["Src/Nested/Inner"]);
    expect(dirsToReload(repo, ["C:/work/repo/src"], searched)).toEqual(["", "Src/Nested/Inner", "Src/Nested2"]);
    expect(dirsToReload(repo, ["C:/work/repo/src/new.txt"], searched)).toEqual([]);
  });

  it("deduplicates overlapping changes without treating literal backslashes as separators on Unix", () => {
    vi.stubGlobal("navigator", { userAgent: "Linux" });
    const changed = ["/repo/src", "/repo/src/lib", "/repo/src/lib/file", "/repo/src"];
    expect(dirsToReload("/repo", changed, ["", "src", "src/lib", "src\\lib", "Src/lib"])).toEqual([
      "", "src", "src/lib",
    ]);
  });
});

describe("touchesFile", () => {
  it("includes ancestor directories but excludes similarly named siblings", () => {
    const file = "Src/Nested/file.txt";
    expect(touchesFile(repo, ["C:/WORK/Repo/src"], file)).toBe(true);
    expect(touchesFile(repo, ["C:/work/Repo/Src/Nest"], file)).toBe(false);
    expect(touchesFile(repo, [repo], file)).toBe(true);
    expect(touchesFile(repo, ["C:/work"], file)).toBe(false);
  });

  it("is true for the file itself or a HEAD, ref, or index change", () => {
    expect(touchesFile(repo, ["C:\\work\\Repo\\src\\a.ts"], "src/a.ts")).toBe(true);
    expect(touchesFile(repo, ["C:\\work\\Repo\\.git\\HEAD"], "src/a.ts")).toBe(true);
    expect(touchesFile(repo, ["C:\\work\\Repo\\src\\b.ts"], "src/a.ts")).toBe(false);
    expect(touchesFile(repo, null, "src/a.ts")).toBe(true);
  });
});
