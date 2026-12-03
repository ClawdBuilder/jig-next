import type { WorkbenchAssertion, WorkbenchChoice, WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { describe, expect, test } from "vitest";
import type { UiApprovalAnswer } from "../../src/types.ts";
import { ApiError } from "./api.ts";
import { answerQuestion } from "./approvals.ts";
import type { AnswerPorts } from "./approvals.ts";
import type { AnswerState } from "./model.ts";

const question: WorkbenchQuestion = {
  version: 1,
  id: "6f1c1c8e-2a4d-4a39-9d62-5f4f7b1d9a10",
  gatewayPid: 4242,
  cwd: "/work/orders-api",
  tool: "git-forge",
  header: "Open a pull request in orders-api",
  summary: "",
  askedAt: "2026-03-04T05:06:07.000Z",
  expiresAt: "2026-03-04T05:16:07.000Z",
  choices: ["allow", "allow-session", "decline"],
  passkey: { rpId: "localhost", origin: "http://localhost:4321", credentialIds: ["BwgJ"], challenges: { allow: "BAUG", "allow-session": "AQID" } },
};

const assertion: WorkbenchAssertion = { credentialId: "BwgJ", clientDataJSON: "AQID", authenticatorData: "-_8", signature: "BAUG" };

/** Ports that record what they were asked, and answer as told. */
function ports(options: { sign?: () => Promise<WorkbenchAssertion>; send?: (answer: UiApprovalAnswer) => Promise<void> } = {}) {
  const signed: [string, WorkbenchChoice][] = [];
  const sent: UiApprovalAnswer[] = [];
  const given: AnswerPorts = {
    sign: async (asked, choice) => {
      signed.push([asked.id, choice]);
      return (options.sign ?? (async () => assertion))();
    },
    send: async (answer) => {
      sent.push(answer);
      await (options.send ?? (async () => undefined))(answer);
    },
  };
  return { given, signed, sent };
}

async function run(choice: WorkbenchChoice, given: AnswerPorts, signal?: AbortSignal): Promise<AnswerState[]> {
  const states: AnswerState[] = [];
  await answerQuestion(question, choice, 7, given, (state) => states.push(state), signal);
  return states;
}

describe("a yes", () => {
  test("asks the passkey for that choice, then sends the assertion, and ends as sent", async () => {
    const { given, signed, sent } = ports();
    expect(await run("allow", given)).toEqual([{ kind: "signing" }, { kind: "sending" }, { kind: "sent", revision: 7 }]);
    expect(signed).toEqual([[question.id, "allow"]]);
    expect(sent).toEqual([{ id: question.id, choice: "allow", assertion }]);
  });

  test("for the session is sent as that choice", async () => {
    const { given, sent } = ports();
    await run("allow-session", given);
    expect(sent[0]?.choice).toBe("allow-session");
  });

  test("that the person cancels sends nothing, and says so", async () => {
    const { given, sent } = ports({ sign: async () => Promise.reject(new DOMException("closed", "NotAllowedError")) });
    expect(await run("allow", given)).toEqual([{ kind: "signing" }, { kind: "cancelled" }]);
    expect(sent).toEqual([]);
  });

  test("that the browser cannot do sends nothing, and says why", async () => {
    const { given, sent } = ports({ sign: async () => Promise.reject(new DOMException("x", "SecurityError")) });
    const states = await run("allow", given);
    expect(states.at(-1)).toEqual({ kind: "failed", message: expect.stringContaining("Nothing was sent.") });
    expect(sent).toEqual([]);
  });

  test("whose prompt was stopped because the question left sends nothing", async () => {
    const stop = new AbortController();
    const { given, sent } = ports({
      sign: async () => {
        stop.abort();
        return Promise.reject(new DOMException("aborted", "AbortError"));
      },
    });
    expect(await run("allow", given, stop.signal)).toEqual([{ kind: "signing" }, { kind: "cancelled" }]);
    expect(sent).toEqual([]);
  });
});

describe("a no", () => {
  test("needs no passkey: it is sent as it is, with no assertion", async () => {
    const { given, signed, sent } = ports();
    expect(await run("decline", given)).toEqual([{ kind: "sending" }, { kind: "sent", revision: 7 }]);
    expect(signed).toEqual([]);
    expect(sent).toEqual([{ id: question.id, choice: "decline" }]);
  });
});

describe("what the server says", () => {
  test("a 409 means an answer is already there, which is the person's own: it ends as sent", async () => {
    const { given } = ports({ send: async () => Promise.reject(new ApiError(409, "That question already has an answer.")) });
    expect((await run("decline", given)).at(-1)).toEqual({ kind: "sent", revision: 7 });
  });

  test("a refusal is shown in the server's words, and the person may answer again", async () => {
    for (const status of [400, 404]) {
      const { given } = ports({ send: async () => Promise.reject(new ApiError(status, "That question is not waiting any more.")) });
      expect((await run("allow", given)).at(-1)).toEqual({ kind: "failed", message: "That question is not waiting any more." });
    }
  });

  test("a server that cannot be reached says nothing was sent", async () => {
    const { given } = ports({ send: async () => Promise.reject(new TypeError("fetch failed")) });
    expect((await run("decline", given)).at(-1)).toEqual({ kind: "failed", message: "The workbench could not be reached. Nothing was sent." });
  });
});
