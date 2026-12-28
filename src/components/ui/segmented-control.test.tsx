// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SegmentedControl } from "./segmented-control";

it("only reports a mode change when a different enabled option is chosen", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const change = vi.fn();
  try {
    await act(async () => root.render(<SegmentedControl
      label="File view" value="file" onChange={change}
      options={[
        { value: "file", label: "File" },
        { value: "history", label: "History" },
        { value: "disabled", label: "Unavailable", disabled: true },
      ]}
    />));
    const [file, history, disabled] = host.querySelectorAll("button");
    await act(async () => { file.click(); disabled.click(); history.click(); });
    expect(change.mock.calls).toEqual([["history"]]);
  } finally {
    await act(async () => root.unmount());
  }
});
