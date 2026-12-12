import { describe, expect, test } from "vitest";
import type { UiConnectionTest } from "../../src/types.ts";
import { ApiError } from "./api.ts";
import { runConnectionTest } from "./connection-tests.ts";
import type { TestEntry } from "./connection-tests.ts";
import { isTestable } from "./connection-model.ts";

const NOW = new Date("2026-03-04T05:06:07.000Z");
const FOUND: UiConnectionTest = { ok: true, summary: "Signed in as Dana Reyes", ms: 41, at: "2026-03-04T05:06:06.000Z" };

/** Runs a test and gives every state the page was told, in order. */
async function states(send: (id: string) => Promise<UiConnectionTest>, id = "jira"): Promise<TestEntry[]> {
  const told: TestEntry[] = [];
  await runConnectionTest(id, send, (entry) => told.push(entry), () => NOW);
  return told;
}

describe("the connections that can be tested", () => {
  test("are the Jira site, a Mongo database and the log store", () => {
    for (const id of ["jira", "logs", "mongo:staging", "mongo:prod-eu_1.2"]) expect(isTestable(id), id).toBe(true);
    for (const id of ["git", "workflow", "api", "transports:relay", "mongo", "mongo:", "mongo:a b", "jira:x", "logs:prod", "Jira", ""]) {
      expect(isTestable(id), id).toBe(false);
    }
  });
});

describe("running a test", () => {
  test("is running, then the answer the server gave", async () => {
    expect(await states(async () => FOUND)).toEqual([{ running: true }, { running: false, result: FOUND }]);
  });

  test("asks for the connection it was given", async () => {
    const asked: string[] = [];
    await states(async (id) => {
      asked.push(id);
      return FOUND;
    }, "mongo:staging");
    expect(asked).toEqual(["mongo:staging"]);
  });

  test("keeps a failure the server reported as the answer it is", async () => {
    const refused: UiConnectionTest = { ok: false, summary: "No answer within 20 seconds.", at: FOUND.at };
    expect((await states(async () => refused)).at(-1)).toEqual({ running: false, result: refused });
  });

  test("turns a refusal into a failure with the server's own line", async () => {
    const told = await states(async () => {
      throw new ApiError(409, "Another connection is being tested. Try again when it is done.");
    });
    expect(told.at(-1)).toEqual({
      running: false,
      result: { ok: false, summary: "Another connection is being tested. Try again when it is done.", at: NOW.toISOString() },
    });
  });

  test("says that a workbench that cannot test cannot test", async () => {
    const told = await states(async () => {
      throw new ApiError(404, "Not found");
    });
    expect(told.at(-1)?.result?.summary).toBe("This workbench cannot test connections.");
  });

  test("says that nothing was tested when the server cannot be reached", async () => {
    const told = await states(async () => {
      throw new TypeError("fetch failed");
    });
    expect(told.at(-1)).toEqual({
      running: false,
      result: { ok: false, summary: "The workbench could not be reached. Nothing was tested.", at: NOW.toISOString() },
    });
  });

  test("does not show an answer it cannot read", async () => {
    for (const answer of [{}, { ok: true }, { ok: "yes", summary: "x", at: "y" }, { ok: true, summary: 3, at: "y" }, null]) {
      const told = await states(async () => answer as unknown as UiConnectionTest);
      expect(told.at(-1)?.result, JSON.stringify(answer)).toEqual({
        ok: false,
        summary: "The workbench's answer could not be read.",
        at: NOW.toISOString(),
      });
    }
  });
});
