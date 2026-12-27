// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { localSyntaxRows } from "./syntax-rows";
import { useSyntax } from "./use-file-syntax";
import { requestSyntax, type SyntaxSource } from "./syntax-requests";

vi.mock("./syntax-requests", () => ({ requestSyntax: vi.fn() }));

it("coalesces edits, cancels obsolete work and drops paint when highlighting is disabled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const read = vi.mocked(requestSyntax);
  const cancel = vi.fn();
  read.mockReturnValue(cancel);
  const source: SyntaxSource = { kind: "text", language: "json", lines: ["true"] };
  function Viewer({ input }: { input: SyntaxSource | null }) {
    return useSyntax(input) ? "colored" : "plain";
  }
  const render = (input: SyntaxSource | null) => act(async () => root.render(<Viewer input={input} />));
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(16); });
  try {
    await render({ ...source, lines: ["false"] });
    await render(source);
    await tick();
    expect(read).toHaveBeenCalledExactlyOnceWith(source, expect.any(Function));
    await act(async () => read.mock.calls[0][1](localSyntaxRows([[]])));
    expect(host.textContent).toBe("colored");
    await render(null);
    expect(cancel).toHaveBeenCalledOnce();
    await render(source);
    expect(host.textContent).toBe("plain");
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
  expect(cancel).toHaveBeenCalledTimes(2);
});
