import { expect, it } from "vitest";
import { sparseCheckoutError } from "./sparse-checkout";

it("preserves diagnostics outside known sparse checkout validation messages", () => {
  for (const message of ["constructor", "__proto__", "Could not update file.txt"]) {
    expect(sparseCheckoutError(new Error(message))).toBe(message);
  }
});
