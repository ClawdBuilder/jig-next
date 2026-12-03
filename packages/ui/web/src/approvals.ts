// How a person answers a question on this page: a no goes straight to the server; a yes first asks the passkey, and sends
// the assertion only when the person gave it. Whatever is not sent stays unsent: a cancelled prompt sends nothing.
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkbenchAssertion, WorkbenchChoice, WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiApprovalAnswer, UiApprovals } from "../../src/types.ts";
import { answerApproval, ApiError, getApprovals } from "./api.ts";
import type { AnswerState } from "./model.ts";
import { describePasskeyError, isCancelled, signWithPasskey } from "./passkey.ts";

/** What answering needs from the browser and the server, so a test can stand in for both. */
export interface AnswerPorts {
  sign(question: WorkbenchQuestion, choice: WorkbenchChoice, signal: AbortSignal): Promise<WorkbenchAssertion>;
  send(answer: UiApprovalAnswer): Promise<void>;
}

const realPorts: AnswerPorts = {
  sign: (question, choice, signal) => signWithPasskey(question, choice, signal),
  send: (answer) => answerApproval(answer),
};

/** The server's own short message for a refusal; a network failure has none. */
function sendFailure(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "The workbench could not be reached. Nothing was sent.";
}

/**
 * Answers one question and reports where it stands through `set`. `revision` is the approvals revision the page has now.
 * A yes that the person cancels sends nothing and ends as `cancelled`; so does a prompt that fails, as `failed`.
 */
export async function answerQuestion(
  question: WorkbenchQuestion,
  choice: WorkbenchChoice,
  revision: number,
  ports: AnswerPorts,
  set: (state: AnswerState) => void,
  signal: AbortSignal = new AbortController().signal,
): Promise<void> {
  let assertion: WorkbenchAssertion | undefined;
  if (choice !== "decline") {
    set({ kind: "signing" });
    try {
      assertion = await ports.sign(question, choice, signal);
    } catch (error) {
      set(isCancelled(error) || signal.aborted ? { kind: "cancelled" } : { kind: "failed", message: describePasskeyError(error) });
      return;
    }
  }
  set({ kind: "sending" });
  try {
    await ports.send({ id: question.id, choice, ...(assertion === undefined ? {} : { assertion }) });
    set({ kind: "sent", revision });
  } catch (error) {
    // An answer already there is the person's own earlier one: the gateway has it, or will.
    if (error instanceof ApiError && error.status === 409) set({ kind: "sent", revision });
    else set({ kind: "failed", message: sendFailure(error) });
  }
}

/** What a row and its buttons use. */
export interface AnswerApi {
  states: Readonly<Record<string, AnswerState>>;
  /** The approvals revision the questions on the page were read at. */
  fetched: number;
  /** True while some question's passkey prompt is open: the browser shows one at a time. */
  signing: boolean;
  answer(question: WorkbenchQuestion, choice: WorkbenchChoice): void;
}

/** The questions as the server last said, whether this host has approvals at all, and the revision they were read at. */
export function useApprovals(revision: number): { approvals: UiApprovals | undefined; unavailable: boolean; fetched: number } {
  const [state, setState] = useState<{ approvals: UiApprovals | undefined; unavailable: boolean; fetched: number }>({
    approvals: undefined,
    unavailable: false,
    fetched: -1,
  });
  useEffect(() => {
    const controller = new AbortController();
    getApprovals(controller.signal).then(
      (approvals) => setState({ approvals, unavailable: false, fetched: revision }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // A 404 is a host with no approvals; any other failure keeps what was last read.
        if (error instanceof ApiError && error.status === 404) setState({ approvals: undefined, unavailable: true, fetched: revision });
      },
    );
    return () => controller.abort();
  }, [revision]);
  return state;
}

/**
 * The answers in progress, by question. `fetched` is the approvals revision the `waiting` questions were read at, and
 * `revision` the one the page has now (a fetch for it may still be on its way). A question that has left the page is
 * forgotten, and its passkey prompt closed.
 */
export function useAnswers(waiting: readonly WorkbenchQuestion[], fetched: number, revision: number, ports: AnswerPorts = realPorts): AnswerApi {
  const [states, setStates] = useState<Record<string, AnswerState>>({});
  const prompts = useRef(new Map<string, AbortController>());
  const latest = useRef({ states, revision });
  latest.current = { states, revision };

  useEffect(() => {
    const here = new Set(waiting.map((question) => question.id));
    for (const [id, controller] of prompts.current) {
      if (!here.has(id)) {
        controller.abort();
        prompts.current.delete(id);
      }
    }
    setStates((before) => {
      const stale = Object.keys(before).filter((id) => !here.has(id));
      if (stale.length === 0) return before;
      const next = { ...before };
      for (const id of stale) delete next[id];
      return next;
    });
  }, [waiting]);

  useEffect(() => () => prompts.current.forEach((controller) => controller.abort()), []);

  const answer = useCallback(
    (question: WorkbenchQuestion, choice: WorkbenchChoice) => {
      const current = latest.current.states[question.id]?.kind;
      if (current === "signing" || current === "sending") return;
      const controller = new AbortController();
      prompts.current.set(question.id, controller);
      void answerQuestion(question, choice, latest.current.revision, ports, (state) => setStates((before) => ({ ...before, [question.id]: state })), controller.signal);
    },
    [ports],
  );

  const signing = Object.values(states).some((state) => state.kind === "signing");
  return { states, fetched, signing, answer };
}
