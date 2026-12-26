import { afterEach, describe, expect, it, vi } from "vitest";
import { activityApi, withCancellableRead } from "@/lib/activity";
import { emptyBinaryDiff } from "@/lib/git";
import { P4_LOGIN, p4Api } from "@/lib/p4";
import type { P4Connection } from "@/types/p4";
import { p4ReadRequest, pendingDiffRequest, pendingRefreshRequest, withP4Login } from "./p4-requests";

const signal = new AbortController().signal;
const connection: P4Connection = {
  root: "C:\\work\\client", port: "ssl:perforce.example.com:1666", user: "alice", client: "dev-pc",
  charset: "utf8", stream: null, server: "",
};

afterEach(() => vi.restoreAllMocks());

describe("Perforce credential retries", () => {
  it("does not prompt when a superseded read reports an expired ticket during cleanup", async () => {
    const controller = new AbortController();
    const close = vi.fn(async () => controller.abort());
    vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
    const login = vi.fn(async () => {});
    const read = vi.fn(async () => { throw new Error(P4_LOGIN); });
    const task = withP4Login(() => withCancellableRead(controller.signal, read), login);
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    expect(login).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([false, true])("keeps a resumed workspace diff non-interactive (shelved: %s)", async (shelved) => {
    const read = vi.spyOn(p4Api, shelved ? "shelfDiff" : "openedDiff").mockRejectedValue(P4_LOGIN);
    const interactive = vi.fn();
    const request = pendingDiffRequest(connection, "42", "//depot/main/a.bin", shelved, false, signal);
    await expect(p4ReadRequest(request, true, interactive)).rejects.toBe(P4_LOGIN);
    expect(read).toHaveBeenCalledOnce();
    expect(interactive).not.toHaveBeenCalled();
  });

  it("keeps a background refresh non-interactive after its ticket expires", async () => {
    const refresh = vi.spyOn(p4Api, "refreshPending").mockRejectedValue(P4_LOGIN);
    const interactive = vi.fn();
    await expect(pendingRefreshRequest(connection, true, interactive)).rejects.toBe(P4_LOGIN);
    expect(refresh).toHaveBeenCalledOnce();
    expect(interactive).not.toHaveBeenCalled();
  });

  it("lets a user-started refresh log in and retry its original workspace", async () => {
    const refresh = vi.spyOn(p4Api, "refreshPending").mockRejectedValueOnce(P4_LOGIN).mockResolvedValueOnce([]);
    const login = vi.fn(async () => {});
    const result = await pendingRefreshRequest(connection, false, (request) => withP4Login(request, login), undefined, "refresh", true);
    expect(result).toEqual([]);
    expect(login).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenLastCalledWith(connection, undefined, "refresh", true);
  });

  it("creates a fresh opened-file diff request after logging in", async () => {
    const diff = emptyBinaryDiff("a.bin");
    const opened = vi.spyOn(p4Api, "openedDiff").mockRejectedValueOnce(new Error(P4_LOGIN)).mockResolvedValueOnce(diff);
    const login = vi.fn(async () => { expect(opened).toHaveBeenCalledTimes(1); });
    const request = pendingDiffRequest(connection, "42", "//depot/main/a.bin", false, false, signal);

    expect(opened).not.toHaveBeenCalled();
    expect(await withP4Login(request, login)).toBe(diff);
    expect(login).toHaveBeenCalledOnce();
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenLastCalledWith(connection, "//depot/main/a.bin", false, signal);
  });

  it("retries a shelved-file diff with its original changelist", async () => {
    const diff = emptyBinaryDiff("a.bin");
    const shelved = vi.spyOn(p4Api, "shelfDiff").mockRejectedValueOnce(P4_LOGIN).mockResolvedValueOnce(diff);
    expect(await withP4Login(pendingDiffRequest(connection, "42", "//depot/main/a.bin", true, true, signal), async () => {})).toBe(diff);
    expect(shelved).toHaveBeenCalledTimes(2);
    expect(shelved).toHaveBeenLastCalledWith(connection, "//depot/main/a.bin", "42", true, signal);
  });

  it("does not retry unrelated failures or a cancelled login", async () => {
    const login = vi.fn();
    const failed = vi.fn().mockRejectedValue(new Error("Unavailable"));
    await expect(withP4Login(failed, login)).rejects.toThrow("Unavailable");
    expect(login).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledOnce();

    const expired = vi.fn().mockRejectedValue(new Error(P4_LOGIN));
    await expect(withP4Login(expired, async () => { throw new Error("Login cancelled"); })).rejects.toThrow("Login cancelled");
    expect(expired).toHaveBeenCalledOnce();
  });
});

it("requests login from the native error code regardless of diagnostic wording", async () => {
  const request = vi.fn().mockRejectedValueOnce({code:"p4LoginRequired", message:"Ticket expired"}).mockResolvedValue("done");
  const login = vi.fn(async () => {});
  await expect(withP4Login(request, login)).resolves.toBe("done");
  expect(login).toHaveBeenCalledOnce();
});
