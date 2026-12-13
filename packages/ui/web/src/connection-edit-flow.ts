// How the form's three requests run, and what the page shows while they do: a review of a draft (a preview, and the token
// that lets it be saved), a save, and a test of a draft. Each reports where it stands through `set`, and none rejects: what
// goes wrong becomes words for the person. The server is passed in, so connection-edit-flow.test.ts needs no network.
import type {
  UiConnectionDraft,
  UiConnectionPreview,
  UiConnectionSaved,
  UiConnectionTest,
  UiRuleExplainRequest,
  UiRuleExplanation,
} from "../../src/types.ts";
import { ApiError, explainGitRule, previewConnection, saveConnection, testConnectionDraft } from "./api.ts";
import { keyOf } from "./connection-edit.ts";

export interface EditApi {
  preview(draft: UiConnectionDraft): Promise<UiConnectionPreview>;
  save(token: string): Promise<UiConnectionSaved>;
  testDraft(draft: UiConnectionDraft): Promise<UiConnectionTest>;
  /** Says a git rule in words while it is typed. */
  explain(request: UiRuleExplainRequest): Promise<UiRuleExplanation>;
}

export const serverApi: EditApi = {
  preview: (draft) => previewConnection(draft),
  save: (token) => saveConnection(token),
  testDraft: (draft) => testConnectionDraft(draft),
  explain: (request) => explainGitRule(request),
};

/** A review: running, or the preview of the draft whose key it holds, or why none came. */
export interface ReviewEntry {
  running: boolean;
  /** The draft it is of (`keyOf`): a change to the form makes it stale. */
  key: string;
  preview?: UiConnectionPreview;
  error?: string;
  /** The form says what the settings already say: there is nothing to review, and nothing was asked. */
  unchanged?: true;
}

export interface SaveEntry {
  running: boolean;
  saved?: UiConnectionSaved;
  error?: string;
}

export interface DraftTestEntry {
  running: boolean;
  result?: UiConnectionTest;
}

const UNREACHED = "The workbench could not be reached. Nothing was changed.";

/** The words for a request that did not answer: the server's own line, or that it could not be reached. */
export function wordsFor(error: unknown, what: "review" | "save" | "test"): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return "This workbench cannot change connections.";
    return error.message;
  }
  return what === "test" ? "The workbench could not be reached. Nothing was tested." : UNREACHED;
}

const isPreview = (value: unknown): value is UiConnectionPreview => {
  const one = value as Partial<UiConnectionPreview> | null;
  return (
    typeof one === "object" &&
    one !== null &&
    typeof one.diff === "string" &&
    Array.isArray(one.warnings) &&
    Array.isArray(one.problems) &&
    typeof one.file === "string"
  );
};

const isSaved = (value: unknown): value is UiConnectionSaved => {
  const one = value as Partial<UiConnectionSaved> | null;
  return typeof one === "object" && one !== null && typeof one.message === "string" && typeof one.file === "string";
};

const isAnswer = (value: unknown): value is UiConnectionTest => {
  const one = value as Partial<UiConnectionTest> | null;
  return typeof one === "object" && one !== null && typeof one.ok === "boolean" && typeof one.summary === "string" && typeof one.at === "string";
};

/** Asks what the draft would change, and reports the answer with the key of the draft it is of. */
export async function runReview(draft: UiConnectionDraft, api: EditApi, set: (entry: ReviewEntry) => void): Promise<void> {
  const key = keyOf(draft);
  // An edit that changes nothing is not a problem to show in red, and needs no request.
  if (draft.action === "edit" && Object.keys(draft.values).length === 0 && (draft.newEnvironments?.length ?? 0) === 0) {
    set({ running: false, key, unchanged: true });
    return;
  }
  set({ running: true, key });
  try {
    const answer: unknown = await api.preview(draft);
    if (isPreview(answer)) set({ running: false, key, preview: answer });
    else set({ running: false, key, error: "The workbench's answer could not be read." });
  } catch (error) {
    set({ running: false, key, error: wordsFor(error, "review") });
  }
}

/** Writes the change a review offered. A refusal is words, and the review is over: it needs another. */
export async function runSave(token: string, api: EditApi, set: (entry: SaveEntry) => void): Promise<void> {
  set({ running: true });
  try {
    const answer: unknown = await api.save(token);
    if (isSaved(answer)) set({ running: false, saved: answer });
    else set({ running: false, error: "The workbench's answer could not be read. Look at jig.json before you try again." });
  } catch (error) {
    set({ running: false, error: wordsFor(error, "save") });
  }
}

/** Tests the draft that is not saved; whatever goes wrong ends as a failed test with a plain line. */
export async function runDraftTest(
  draft: UiConnectionDraft,
  api: EditApi,
  set: (entry: DraftTestEntry) => void,
  now: () => Date = () => new Date(),
): Promise<void> {
  set({ running: true });
  try {
    const answer: unknown = await api.testDraft(draft);
    set({
      running: false,
      result: isAnswer(answer) ? answer : { ok: false, summary: "The workbench's answer could not be read.", at: now().toISOString() },
    });
  } catch (error) {
    set({ running: false, result: { ok: false, summary: wordsFor(error, "test"), at: now().toISOString() } });
  }
}
