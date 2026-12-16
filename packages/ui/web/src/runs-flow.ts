// How the page's requests about runs run, and what it shows while they do: a review of a start (which starts nothing), the
// start the review offered, a stop, and a reply. Each reports where it stands through `set`, and none rejects: what goes
// wrong becomes words for the person. The server is passed in, so runs-flow.test.ts needs no network.
import type { UiRunPreview, UiRunRequest } from "../../src/types.ts";
import { ApiError, previewRun, replyToRun, startRun, stopRun } from "./api.ts";
import type { RunAnswer } from "./api.ts";
import { startProblems, startRequestOf } from "./runs.ts";
import type { StartForm } from "./runs.ts";

export interface RunsServer {
  preview(request: UiRunRequest): Promise<UiRunPreview>;
  start(token: string): Promise<RunAnswer>;
  stop(id: string): Promise<RunAnswer>;
  reply(id: string, message: string): Promise<RunAnswer>;
}

export const runsServer: RunsServer = {
  preview: (request) => previewRun(request),
  start: (token) => startRun(token),
  stop: (id) => stopRun(id),
  reply: (id, message) => replyToRun(id, message),
};

/** A review: running, or the preview it came to, or why none came. */
export interface ReviewEntry {
  running: boolean;
  preview?: UiRunPreview;
  error?: string;
}

/** A start, a stop or a reply: running, or what it came to, or why it did not. */
export interface ActionEntry {
  running: boolean;
  answer?: RunAnswer;
  error?: string;
}

const UNREACHED = "The workbench could not be reached. Nothing was changed.";

/** The words for a request that did not answer: the server's own line, or that it could not be reached. */
export function wordsFor(error: unknown, what: "review" | "start" | "stop" | "reply"): string {
  if (error instanceof ApiError) {
    if (error.status === 404 && error.message === "Not found") return "This workbench cannot start or stop agents.";
    if (error.status === 404 && (what === "stop" || what === "reply")) return "There is no such run any more.";
    return error.message;
  }
  return what === "start" || what === "reply" ? "The workbench could not be reached. Look at the Runs page before you try again." : UNREACHED;
}

const isPreview = (value: unknown): value is UiRunPreview => {
  const one = value as Partial<UiRunPreview> | null;
  return typeof one === "object" && one !== null && Array.isArray(one.problems);
};

const isAnswer = (value: unknown): value is RunAnswer => {
  const one = value as Partial<RunAnswer> | null;
  return typeof one === "object" && one !== null && typeof one.run === "object" && one.run !== null && typeof one.run.id === "string";
};

/** Asks what the form would start. A form with a blank field asks nothing. */
export async function runReview(form: StartForm, api: RunsServer, set: (entry: ReviewEntry) => void): Promise<void> {
  const blank = startProblems(form);
  if (blank.length > 0) {
    set({ running: false, preview: { problems: blank } });
    return;
  }
  set({ running: true });
  try {
    const answer: unknown = await api.preview(startRequestOf(form));
    if (isPreview(answer)) set({ running: false, preview: answer });
    else set({ running: false, error: "The workbench's answer could not be read." });
  } catch (error) {
    set({ running: false, error: wordsFor(error, "review") });
  }
}

async function act(
  what: "start" | "stop" | "reply",
  call: () => Promise<RunAnswer>,
  set: (entry: ActionEntry) => void,
): Promise<void> {
  set({ running: true });
  try {
    const answer: unknown = await call();
    if (isAnswer(answer)) set({ running: false, answer });
    else set({ running: false, error: "The workbench's answer could not be read. Look at the Runs page before you try again." });
  } catch (error) {
    set({ running: false, error: wordsFor(error, what) });
  }
}

/** Starts what a review offered. A refusal is words, and the review is over: it needs another. */
export const runStart = (token: string, api: RunsServer, set: (entry: ActionEntry) => void): Promise<void> =>
  act("start", () => api.start(token), set);

export const runStop = (id: string, api: RunsServer, set: (entry: ActionEntry) => void): Promise<void> =>
  act("stop", () => api.stop(id), set);

export const runReply = (id: string, message: string, api: RunsServer, set: (entry: ActionEntry) => void): Promise<void> =>
  act("reply", () => api.reply(id, message), set);
