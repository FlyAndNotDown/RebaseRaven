import { expect, it } from "vitest";
import { refreshDirectories } from "./p4-directory-refresh";

it("refreshes open ancestors of touched files and falls back for unknown mappings", () => {
  const open = new Set(["/root/a", "/root/a/sub", "/root/ab"]);
  expect(refreshDirectories("/root", open, ["/root/a/sub/file"])).toEqual(["", "/root/a", "/root/a/sub"]);
  expect(refreshDirectories("/root", open, ["/root/a/..."])).toEqual(["", ...open]);
  expect(refreshDirectories("/root", open, ["/root/a/file", "//depot/other"])).toEqual(["", ...open]);
});
