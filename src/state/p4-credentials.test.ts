import { afterEach, expect, it, vi } from "vitest";
import { p4Api, P4_LOGIN } from "@/lib/p4";
import { withConnectionLogin } from "./p4-credentials";

const auth = { port: "ssl:server.example.com:1666", user: "alice", charset: "utf8", password: "" };

afterEach(() => vi.restoreAllMocks());

it("uses the current ticket first and only retries once after a saved login", async () => {
  const request = vi.fn().mockResolvedValueOnce("ready").mockRejectedValue(P4_LOGIN);
  const auto = vi.spyOn(p4Api, "trySavedLogin").mockResolvedValue(true);
  await expect(withConnectionLogin(auth, false, request)).resolves.toBe("ready");
  expect(auto).not.toHaveBeenCalled();
  await expect(withConnectionLogin(auth, false, request)).rejects.toBe(P4_LOGIN);
  expect(request).toHaveBeenCalledTimes(3);
  expect(auto).toHaveBeenCalledExactlyOnceWith(auth);
});

it("never consults the credential store for insecure connections, typed passwords or trust failures", async () => {
  const auto = vi.spyOn(p4Api, "trySavedLogin");
  const save = vi.spyOn(p4Api, "rememberLogin");
  const request = vi.fn().mockRejectedValue(P4_LOGIN);
  const insecure = { ...auth, port: "server.example.com:1666", password: "sample" };
  await expect(withConnectionLogin(insecure, true, request)).rejects.toBe(P4_LOGIN);
  await expect(withConnectionLogin({ ...auth, password: "sample" }, false, request)).rejects.toBe(P4_LOGIN);
  request.mockRejectedValueOnce(new Error("Untrusted server"));
  await expect(withConnectionLogin(auth, false, request)).rejects.toThrow("Untrusted server");
  expect(auto).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
