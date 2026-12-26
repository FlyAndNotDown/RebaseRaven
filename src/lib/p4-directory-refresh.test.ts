import { afterEach, expect, it, vi } from "vitest";
import { refreshDirectories } from "./p4-directory-refresh";

afterEach(() => { vi.unstubAllGlobals(); });

it("refreshes open ancestors of touched files and falls back for unknown mappings", () => {
  const open = new Set(["/root/a", "/root/a/sub", "/root/ab"]);
  expect(refreshDirectories("/root", open, ["/root/a/sub/file"])).toEqual(["", "/root/a", "/root/a/sub"]);
  expect(refreshDirectories("/root", open, ["/root/a/..."])).toEqual(["", ...open]);
  expect(refreshDirectories("/root", open, ["/root/a/file", "//depot/other"])).toEqual(["", ...open]);
  expect(refreshDirectories("/root", open, ["/root/a/../outside"])).toEqual(["", ...open]);
  expect(refreshDirectories("/root", open, ["/root/file"])).toEqual([""]);
});

it("matches Windows directory aliases while preserving the displayed path", () => {
  vi.stubGlobal("navigator", { userAgent: "Windows" });
  const open = new Set(["D:\\Work\\Art", "D:\\Work\\Artwork"]);
  const files = ["\\\\?\\D:\\WORK\\art\\mesh", "d:/work/Art/texture"];
  expect(refreshDirectories("D:\\Work", open, files)).toEqual(["", "D:\\Work\\Art"]);
});

it("leaves unrelated POSIX siblings that only differ in case alone", () => {
  vi.stubGlobal("navigator", { userAgent: "Linux" });
  const open = new Set(["/work/Art", "/work/art", "/work/ART"]);
  expect(refreshDirectories("/work", open, ["/work/art/file.txt"])).toEqual(["", "/work/art"]);
});
