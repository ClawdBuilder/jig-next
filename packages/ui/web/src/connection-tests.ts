// How a person tests a saved connection on this page: one test at a time (the server runs one at a time), and the last
// answer for each connection is kept while the page stays open, so leaving a connection's page and coming back shows it.
// Whatever goes wrong becomes an answer the page shows as a failure; nothing here rejects.
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiConnectionTest } from "../../src/types.ts";
import { ApiError, testConnectionById } from "./api.ts";

/** One connection's test: running now, and/or the last answer. */
export interface TestEntry {
  running: boolean;
  result?: UiConnectionTest;
}

export type TestStates = Readonly<Record<string, TestEntry>>;

/** What a connection's page uses. */
export interface ConnectionTests {
  states: TestStates;
  /** True while any test runs: another one would be refused until it ends. */
  busy: boolean;
  run(id: string): void;
}

/** How the server is asked, so a test can stand in for it. */
export type SendTest = (id: string) => Promise<UiConnectionTest>;

const failure = (summary: string, now: () => Date): UiConnectionTest => ({ ok: false, summary, at: now().toISOString() });

const isAnswer = (value: unknown): value is UiConnectionTest => {
  const one = value as Partial<UiConnectionTest> | null;
  return typeof one === "object" && one !== null && typeof one.ok === "boolean" && typeof one.summary === "string" && typeof one.at === "string";
};

/** The words for a request that did not give an answer: the server's own line, or that it could not be reached. */
function wordsFor(error: unknown): string {
  if (error instanceof ApiError) return error.status === 404 ? "This workbench cannot test connections." : error.message;
  return "The workbench could not be reached. Nothing was tested.";
}

/**
 * Tests one connection and reports where it stands through `set`: running, then the answer. An answer the page cannot read
 * and a request that fails both end as a failure with a plain line, never as a thrown error.
 */
export async function runConnectionTest(
  id: string,
  send: SendTest,
  set: (entry: TestEntry) => void,
  now: () => Date = () => new Date(),
): Promise<void> {
  set({ running: true });
  try {
    const answer: unknown = await send(id);
    set({ running: false, result: isAnswer(answer) ? answer : failure("The workbench's answer could not be read.", now) });
  } catch (error) {
    set({ running: false, result: failure(wordsFor(error), now) });
  }
}

export function useConnectionTests(send: SendTest = (id) => testConnectionById(id)): ConnectionTests {
  const [states, setStates] = useState<TestStates>({});
  const latest = useRef(states);
  latest.current = states;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const busy = Object.values(states).some((entry) => entry.running);
  const run = useCallback(
    (id: string) => {
      if (Object.values(latest.current).some((entry) => entry.running)) return;
      void runConnectionTest(id, send, (entry) => {
        if (mounted.current) setStates((before) => ({ ...before, [id]: entry }));
      });
    },
    [send],
  );
  return { states, busy, run };
}
