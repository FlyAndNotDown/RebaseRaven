import { expect, it } from "vitest";
import { errorCode, GIT_MISSING, P4_LOGIN, P4_MISSING } from "./native-error";

it("prefers structured error codes and recognizes legacy command messages", () => {
  expect(errorCode({ code: "offline", message: P4_LOGIN })).toBe("offline");
  expect(errorCode(new Error(GIT_MISSING))).toBe("gitMissing");
  expect(errorCode(P4_MISSING)).toBe("p4Missing");
  expect(errorCode(P4_LOGIN)).toBe("p4LoginRequired");
});

it.each(["constructor", "toString", "__proto__"])("leaves %s without an inferred code", message => {
  expect(errorCode(new Error(message))).toBeUndefined();
});
