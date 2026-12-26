import { afterEach, expect, it, vi } from "vitest";
import { addScanFolders } from "./p4-workspace-scan";

afterEach(() => { vi.unstubAllGlobals(); });

it("folds Windows scopes by path component and preserves sibling names", () => {
  vi.stubGlobal("navigator", {userAgent: "Windows"});
  const root = "W:\\project";
  const folders = addScanFolders(root, ["W:\\project\\Art\\models"], ["w:/PROJECT/art", "W:\\project\\Artist"]);
  expect(folders).toEqual(["w:/PROJECT/art", "W:\\project\\Artist"]);
  expect(addScanFolders(root, [], ["W:\\project-other", "W:\\project\\art"])).toBeNull();
  expect(addScanFolders(root, [], ["w:/project/../outside"])).toBeNull();
});

it("keeps the first spelling and pick order of distinct top-level scopes", () => {
  vi.stubGlobal("navigator", { userAgent: "Windows" });
  const root = "D:\\workspace";
  const current = ["D:/workspace/A/child", "D:/workspace/B"];
  const chosen = ["d:/Workspace/c", "D:/workspace/C/", "D:/workspace/A", "d:/workspace/B/child"];
  expect(addScanFolders(root, current, chosen)).toEqual(["D:/workspace/B", "d:/Workspace/c", "D:/workspace/A"]);
  expect(addScanFolders(root, current, [...chosen, root, "D:/workspace/D"])).toEqual([root]);
  expect(addScanFolders(root, current, [root, "D:/elsewhere"])).toBeNull();
  expect(current).toEqual(["D:/workspace/A/child", "D:/workspace/B"]);
});

it("compares POSIX paths component by component, including the filesystem root", () => {
  vi.stubGlobal("navigator", { userAgent: "Linux" });
  const paths = ["/art/shaders", "/Art", "/artwork", "/art\\shaders", "/art/"];
  expect(addScanFolders("/", [], paths)).toEqual(["/Art", "/artwork", "/art\\shaders", "/art/"]);
  expect(addScanFolders("/", paths, ["/"])).toEqual(["/"]);
  expect(addScanFolders("/art", [], ["/art/shaders/../../other"])).toBeNull();
  expect(addScanFolders("/art/../other", [], ["/art/../other/src"])).toBeNull();
});

it("rejects an obsolete scope when the active workspace changes", () => {
  vi.stubGlobal("navigator", { userAgent: "Linux" });
  expect(addScanFolders("/new", ["/old/assets"], ["/new/assets"])).toBeNull();
});
