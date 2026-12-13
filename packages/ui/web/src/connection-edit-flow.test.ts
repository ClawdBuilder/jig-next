// How the form's requests run and what the page is told: a review that is of one draft, a save that is refused in plain words,
// and a test of a draft that never rejects. The server is a stand-in, so no network is used.
import { describe, expect, test } from "vitest";
import type { UiConnectionDraft, UiConnectionPreview, UiConnectionTest } from "../../src/types.ts";
import { ApiError } from "./api.ts";
import { keyOf } from "./connection-edit.ts";
import { runDraftTest, runReview, runSave, wordsFor } from "./connection-edit-flow.ts";
import type { DraftTestEntry, EditApi, ReviewEntry, SaveEntry } from "./connection-edit-flow.ts";

const DRAFT: UiConnectionDraft = { id: "jira", connector: "jira", action: "edit", values: { site: "https://j.example.com" } };
const PREVIEW: UiConnectionPreview = { diff: "--- a\n+++ b\n", warnings: [], problems: [], token: "t".repeat(32), file: "/x/jig.json" };
const FOUND: UiConnectionTest = { ok: true, summary: "Reached it", at: "2026-12-13T09:00:00.000Z" };
const NOW = () => new Date("2026-12-13T10:00:00.000Z");

/** A server that answers as each test says; `seen` holds what it was asked. */
function api(patch: Partial<EditApi> = {}) {
  const seen: unknown[] = [];
  const server: EditApi = {
    preview: async (draft) => {
      seen.push(["preview", draft]);
      return PREVIEW;
    },
    save: async (token) => {
      seen.push(["save", token]);
      return { message: "Saved.", file: "/x/jig.json", history: "/s/h.json" };
    },
    testDraft: async (draft) => {
      seen.push(["test", draft]);
      return FOUND;
    },
    explain: async () => ({ pass: [], fail: [], formatProblems: [] }),
    ...patch,
  };
  return { seen, server };
}

const steps = <T>(): { entries: T[]; set: (entry: T) => void } => {
  const entries: T[] = [];
  return { entries, set: (entry) => void entries.push(entry) };
};

describe("a review", () => {
  test("of an edit that changes nothing asks nothing, and says so without a problem", async () => {
    const { seen, server } = api();
    const { entries, set } = steps<ReviewEntry>();
    const same: UiConnectionDraft = { id: "jira", connector: "jira", action: "edit", values: {} };
    await runReview(same, server, set);
    expect(entries).toEqual([{ running: false, key: keyOf(same), unchanged: true }]);
    expect(seen).toEqual([]);
  });

  test("runs, then holds the preview with the key of the draft it is of", async () => {
    const { seen, server } = api();
    const { entries, set } = steps<ReviewEntry>();
    await runReview(DRAFT, server, set);
    expect(entries).toEqual([
      { running: true, key: keyOf(DRAFT) },
      { running: false, key: keyOf(DRAFT), preview: PREVIEW },
    ]);
    expect(seen).toEqual([["preview", DRAFT]]);
  });

  test("a refusal of the draft is a preview with problems, not an error", async () => {
    const refused = { ...PREVIEW, problems: ["jira.auth.token: must be a secret reference"], diff: "" };
    delete (refused as Partial<UiConnectionPreview>).token;
    const { server } = api({ preview: async () => refused });
    const { entries, set } = steps<ReviewEntry>();
    await runReview(DRAFT, server, set);
    expect(entries[1]?.preview?.problems).toEqual(["jira.auth.token: must be a secret reference"]);
    expect(entries[1]?.preview?.token).toBeUndefined();
    expect(entries[1]?.error).toBeUndefined();
  });

  test("says the server's own line for a request it rejected, and that it was not reached otherwise", async () => {
    for (const [rejection, words] of [
      [new ApiError(413, "That change is too large."), "That change is too large."],
      [new ApiError(404, "Not found"), "This workbench cannot change connections."],
      [new TypeError("fetch failed"), "The workbench could not be reached. Nothing was changed."],
    ] as const) {
      const { server } = api({ preview: async () => Promise.reject(rejection) });
      const { entries, set } = steps<ReviewEntry>();
      await runReview(DRAFT, server, set);
      expect(entries[1]).toEqual({ running: false, key: keyOf(DRAFT), error: words });
    }
  });

  test("does not take for a preview an answer that is not one", async () => {
    const { server } = api({ preview: async () => ({ nope: 1 }) as unknown as UiConnectionPreview });
    const { entries, set } = steps<ReviewEntry>();
    await runReview(DRAFT, server, set);
    expect(entries[1]).toEqual({ running: false, key: keyOf(DRAFT), error: "The workbench's answer could not be read." });
  });
});

describe("a save", () => {
  test("sends the token and reports what was written", async () => {
    const { seen, server } = api();
    const { entries, set } = steps<SaveEntry>();
    await runSave("t".repeat(32), server, set);
    expect(entries).toEqual([{ running: true }, { running: false, saved: { message: "Saved.", file: "/x/jig.json", history: "/s/h.json" } }]);
    expect(seen).toEqual([["save", "t".repeat(32)]]);
  });

  test("a refusal is the server's words: the file changed, the review ended, the file is not one to write", async () => {
    for (const [status, message] of [
      [409, "jig.json changed since you reviewed this change. Nothing was written. Review it again."],
      [410, "This review has ended. Review the change again."],
      [403, "jig.json is a link, so it was not written."],
    ] as const) {
      const { server } = api({ save: async () => Promise.reject(new ApiError(status, message)) });
      const { entries, set } = steps<SaveEntry>();
      await runSave("t".repeat(32), server, set);
      expect(entries[1]).toEqual({ running: false, error: message });
    }
  });

  test("an answer that cannot be read tells the person to look at the file before trying again", async () => {
    const { server } = api({ save: async () => ({}) as never });
    const { entries, set } = steps<SaveEntry>();
    await runSave("t".repeat(32), server, set);
    expect(entries[1]?.error).toMatch(/Look at jig\.json before you try again/);
    expect(entries[1]?.saved).toBeUndefined();
  });

  test("a request that never arrived says nothing was changed", async () => {
    const { server } = api({ save: async () => Promise.reject(new TypeError("offline")) });
    const { entries, set } = steps<SaveEntry>();
    await runSave("t".repeat(32), server, set);
    expect(entries[1]?.error).toBe("The workbench could not be reached. Nothing was changed.");
  });
});

describe("a test of a draft", () => {
  test("shows the answer it got", async () => {
    const { seen, server } = api();
    const { entries, set } = steps<DraftTestEntry>();
    await runDraftTest(DRAFT, server, set, NOW);
    expect(entries).toEqual([{ running: true }, { running: false, result: FOUND }]);
    expect(seen).toEqual([["test", DRAFT]]);
  });

  test("turns a failure of any kind into a failed test with a plain line", async () => {
    for (const [rejection, summary] of [
      [new ApiError(409, "Another connection is being tested. Try again in a moment."), "Another connection is being tested. Try again in a moment."],
      [new ApiError(404, "Not found"), "This workbench cannot change connections."],
      [new TypeError("offline"), "The workbench could not be reached. Nothing was tested."],
    ] as const) {
      const { server } = api({ testDraft: async () => Promise.reject(rejection) });
      const { entries, set } = steps<DraftTestEntry>();
      await runDraftTest(DRAFT, server, set, NOW);
      expect(entries[1]).toEqual({ running: false, result: { ok: false, summary, at: "2026-12-13T10:00:00.000Z" } });
    }
  });

  test("does not take an answer that is not a test for one", async () => {
    const { server } = api({ testDraft: async () => ({ ok: "yes" }) as never });
    const { entries, set } = steps<DraftTestEntry>();
    await runDraftTest(DRAFT, server, set, NOW);
    expect(entries[1]?.result).toEqual({ ok: false, summary: "The workbench's answer could not be read.", at: "2026-12-13T10:00:00.000Z" });
  });
});

describe("the words for a request that failed", () => {
  test("never quote what an unknown error says", () => {
    expect(wordsFor(new Error("/home/dev/.config/jig/secret-path exploded"), "save")).not.toContain("secret-path");
    expect(wordsFor("x", "review")).toBe("The workbench could not be reached. Nothing was changed.");
    expect(wordsFor(undefined, "test")).toBe("The workbench could not be reached. Nothing was tested.");
  });
});
