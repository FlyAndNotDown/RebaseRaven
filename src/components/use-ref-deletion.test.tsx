// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { button, click, dialog } from "@/test/dialog";
import { useRefDeletion } from "./use-ref-deletion";

const actions = { deleteTag: vi.fn(), deleteRemote: vi.fn() };
vi.mock("@/state/git-context", () => ({ useGitPick: () => actions }));
const first = { tabId: "first", repoPath: "/first" };
const second = { tabId: "second", repoPath: "/second" };
let root: Root;
let host: HTMLElement;

function Harness({ owner, busy }: { owner: typeof first; busy: boolean }) {
  const removal = useRefDeletion(owner, owner === first ? ["origin", "team/core"] : ["backup"], busy);
  return (
    <>
      <button id="tag" onClick={() => removal.requestTag("v1")}>Tag</button>
      <button id="remote" onClick={() => removal.requestRemote("origin")}>Remote</button>
      {removal.dialog}
    </>
  );
}

async function render(owner = first, busy = false) {
  await act(async () => root.render(<Harness owner={owner} busy={busy} />));
}

async function request(kind: "tag" | "remote") {
  await act(async () => host.querySelector<HTMLButtonElement>("#" + kind)!.click());
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLanguagePreference("en");
  host = document.createElement("div");
  root = createRoot(host);
  await render();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the reviewed tag and remote choices together and confirms only once", async () => {
  await request("tag");
  await act(async () => dialog().querySelectorAll<HTMLElement>('[role="checkbox"]')[1].click());
  await render(second);
  expect(dialog().textContent).toContain("the tag on team/core");
  expect(dialog().textContent).not.toContain("backup");
  await act(async () => {
    const confirm = button("Delete");
    confirm.click();
    confirm.click();
  });
  expect(actions.deleteTag).toHaveBeenCalledExactlyOnceWith("v1", ["team/core"], first);
  expect(actions.deleteRemote).not.toHaveBeenCalled();
});

it("clears cancelled choices and leaves the remote unchecked on the next request", async () => {
  await request("tag");
  await act(async () => dialog().querySelector<HTMLElement>('[role="checkbox"]')!.click());
  await click("Cancel");
  await render(second);
  await request("tag");
  expect(dialog().textContent).toContain("Also delete from backup");
  expect(dialog().textContent).not.toContain("team/core");
  await click("Delete");
  expect(actions.deleteTag).toHaveBeenCalledExactlyOnceWith("v1", [], second);
});

it("disables confirmation during a branch deletion and never retargets a remote", async () => {
  await render(first, true);
  await request("remote");
  expect(dialog().querySelector('[role="checkbox"]')).toBeNull();
  expect(button("Delete").disabled).toBe(true);
  await render(second);
  await click("Delete");
  expect(actions.deleteRemote).toHaveBeenCalledExactlyOnceWith("origin", first);
  expect(actions.deleteTag).not.toHaveBeenCalled();
});
