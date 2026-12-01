// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  approveWithoutPasskey: vi.fn(async () => ({ ok: false, message: "Not approved: Jig asks you in your agent session." })),
  askAgent: vi.fn(async () => undefined),
  fetchApprovalOptions: vi.fn(async () => ({ method: "none", canRegister: false })),
  registerPasskey: vi.fn(),
  submitComments: vi.fn(async () => undefined),
}));
vi.mock("@web/api.js", () => api);

import type { DraftComment, ReviewRecord } from "@web/types.js";

import { ReviewActionModal } from "./ReviewActionModal.js";

const draft: DraftComment = { id: "d1", body: "Please keep the null check.", filePath: "src/a.ts", line: 2, side: "new" };
const review: ReviewRecord = {
  id: "r1",
  headSha: "abcdef1234567890",
  fileScope: "branch",
  repos: [],
  status: "awaiting-review",
  createdAt: "2026-11-07T00:00:00.000Z",
  updatedAt: "2026-11-07T00:00:00.000Z",
  comments: [],
  resolutions: [],
  iterations: [{ id: 1, createdAt: "2026-11-07T00:00:00.000Z", diff: "diff --git a/a b/a\n", diffHash: "shown", submittedCommentIds: [], resolutionIds: [] }],
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let drafts: DraftComment[];
let setDraftsFromTest: ((next: DraftComment[]) => void) | undefined;

function click(text: string): void {
  const button = [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === text);
  assert.ok(button, `button ${text} exists`);
  act(() => {
    button.click();
  });
}

function App(): ReturnType<typeof createElement> {
  const [currentDrafts, setDrafts] = useState<DraftComment[]>([draft]);
  const [currentGeneral, setGeneral] = useState("");
  setDraftsFromTest = setDrafts;
  drafts = currentDrafts;
  return createElement(
    "div",
    undefined,
    createElement(
      "button",
      { onClick: () => setDrafts([...currentDrafts, { ...draft, id: `new-${currentDrafts.length}` }]) },
      "Add draft",
    ),
    createElement(ReviewActionModal, {
      drafts: currentDrafts,
      generalComment: currentGeneral,
      isOpen: true,
      onClose: () => undefined,
      onDraftsChange: setDrafts,
      onGeneralCommentChange: setGeneral,
      onReload: async () => undefined,
      review,
    }),
  );
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(createElement(App));
  });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  window.close = vi.fn();
  api.approveWithoutPasskey.mockReset();
  api.approveWithoutPasskey.mockResolvedValue({ ok: false, message: "Not approved: Jig asks you in your agent session." });
  api.submitComments.mockReset();
  api.submitComments.mockResolvedValue(undefined);
  api.fetchApprovalOptions.mockReset();
  api.fetchApprovalOptions.mockResolvedValue({ method: "none", canRegister: false });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("approving with drafts", () => {
  test("discarding starts approval, and a declined approval keeps the drafts", async () => {
    await render();
    click("Approve");
    assert.match(host.textContent ?? "", /You have draft comments/);
    click("Discard comments and approve");
    assert.equal(drafts.length, 1, "discard waits for the approval to succeed");
    await act(async () => {
      await Promise.resolve();
    });
    click("Approve without a passkey");
    await act(async () => undefined);
    assert.equal(drafts.length, 1, "a declined approval must not lose the comment");
    assert.match(host.textContent ?? "", /Jig asks you in your agent session/);
  });

  test("discarding clears the drafts only after the approval succeeds", async () => {
    api.approveWithoutPasskey.mockResolvedValue({ ok: true, method: "confirm" } as unknown as {
      ok: boolean;
      message: string;
    });
    await render();
    click("Approve");
    click("Discard comments and approve");
    await act(async () => {
      await Promise.resolve();
    });
    click("Approve without a passkey");
    await act(async () => undefined);
    assert.equal(drafts.length, 0);
  });


  test("a draft typed after discard is asked about again rather than cleared on success", async () => {
    await render();
    click("Approve");
    click("Discard comments and approve");
    await act(async () => {
      await Promise.resolve();
    });
    const nextDraft: DraftComment = { ...draft, id: "d2", body: "A new comment after discard." };
    await act(async () => {
      setDraftsFromTest?.([draft, nextDraft]);
    });
    assert.match(host.textContent ?? "", /You have draft comments/);
    assert.equal(drafts.length, 2);
    click("Keep reviewing");
    assert.equal(drafts.length, 2);
  });

  test("Try again after a discarded approval does not ask a second time and still waits for success", async () => {
    api.fetchApprovalOptions.mockRejectedValueOnce(new Error("The review server is unreachable."));
    await render();
    click("Approve");
    click("Discard comments and approve");
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(host.textContent ?? "", /Try again/);
    assert.equal(drafts.length, 1, "a failed approval keeps the drafts");
    api.fetchApprovalOptions.mockResolvedValue({ method: "none", canRegister: false });
    api.approveWithoutPasskey.mockResolvedValue({ ok: true, method: "confirm" } as unknown as {
      ok: boolean;
      message: string;
    });
    click("Try again");
    await act(async () => {
      await Promise.resolve();
    });
    click("Approve without a passkey");
    await act(async () => undefined);
    assert.equal(drafts.length, 0);
  });

  test("submit comments is the other path and a failed submit keeps the drafts and shows the error", async () => {
    api.submitComments.mockRejectedValue(new Error("The review server is unreachable."));
    await render();
    click("Approve");
    click("Submit comments");
    await act(async () => undefined);
    assert.equal(drafts.length, 1);
    assert.match(host.textContent ?? "", /The review server is unreachable/);
    assert.equal(api.approveWithoutPasskey.mock.calls.length, 0, "submitting is not approving");
  });
});

describe("a draft typed while a discard is pending", () => {
  test("cancels the discard and asks again", async () => {
    api.approveWithoutPasskey.mockImplementation(() => new Promise(() => undefined));
    await render();
    click("Approve");
    click("Discard comments and approve");
    click("Add draft");
    assert.match(host.textContent ?? "", /You have draft comments/);
    assert.equal(drafts.length, 2);
  });
});
