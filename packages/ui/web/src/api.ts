// The page's one way to the server. The browser is opened at `/#t=<one-time token>`: the token is taken from the fragment,
// the fragment is wiped at once, and the token is swapped for a session token (`POST /api/session`) that is kept in this
// tab's `sessionStorage` and sent as `Authorization: Bearer` on every request. No cookie is used. The live stream is
// read with `fetch` too, since `EventSource` cannot send that header.
import type {
  UiApprovalAnswer,
  UiApprovals,
  UiConnectionDraft,
  UiConnectionFormQuery,
  UiConnectionPreview,
  UiConnectionSaved,
  UiConnectionTest,
  UiRuleExplainRequest,
  UiRuleExplanation,
  UiRun,
  UiRunPreview,
  UiRunRequest,
  UiRuns,
  UiSection,
  UiSetupPreview,
  UiSetupRequest,
  UiSetupResult,
} from "../../src/types.ts";

const SESSION_KEY = "jig-ui-session";
const BOOT_FRAGMENT = /^#t=([A-Za-z0-9_-]{43})$/;

export class ApiError extends Error {
  public readonly status: number;
  public constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let session: string | undefined;

function stored(): string | undefined {
  try {
    return sessionStorage.getItem(SESSION_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The boot token in an address's fragment, or undefined. */
export function bootTokenOf(hash: string): string | undefined {
  return BOOT_FRAGMENT.exec(hash)?.[1];
}

/**
 * Gets this tab a session: from a boot token in the address (wiped from the address and history before anything else),
 * else from this tab's storage. Throws an `ApiError` when there is neither, or the token was refused.
 */
export async function startSession(): Promise<void> {
  const boot = bootTokenOf(window.location.hash);
  if (window.location.hash !== "") history.replaceState(null, "", window.location.pathname + window.location.search);
  if (boot !== undefined) {
    const response = await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: boot }),
      credentials: "omit",
      cache: "no-store",
    });
    const body = (await response.json().catch(() => ({}))) as { token?: unknown; error?: unknown };
    if (response.ok && typeof body.token === "string") {
      session = body.token;
      try {
        sessionStorage.setItem(SESSION_KEY, body.token);
      } catch {
        // Without storage the session lasts until this page is reloaded.
      }
      return;
    }
    // A used token may still leave an earlier session of this tab good.
    if (stored() === undefined) {
      throw new ApiError(response.status, typeof body.error === "string" ? body.error : "The address was refused.");
    }
  }
  session = stored();
  if (session === undefined) {
    throw new ApiError(401, "Open the workbench from the address `jig-v2 ui` printed in your terminal.");
  }
}

function forget(): void {
  session = undefined;
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Nothing to forget.
  }
}

const authorization = (): Record<string, string> => (session === undefined ? {} : { Authorization: `Bearer ${session}` });

/**
 * The JSON object a response carried. A 401 forgets the session: the server was restarted, or it was never good. A good
 * answer whose body is not a JSON object (cut short, say) is an error too, never an empty object the views would read as data.
 */
async function jsonOf<T>(response: Response): Promise<T> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    if (response.status === 401) forget();
    const error = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
    throw new ApiError(response.status, typeof error === "string" ? error : `The server answered ${response.status}.`);
  }
  if (typeof body !== "object" || body === null) {
    throw new ApiError(response.status, "The server's answer could not be read. Reload the page to try again.");
  }
  return body as T;
}

/** GETs an API path as JSON; see `jsonOf` for what counts as an answer. */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  return jsonOf<T>(await fetch(path, { headers: authorization(), credentials: "omit", cache: "no-store", signal }));
}

/** POSTs `body` as JSON to an API path and gives the JSON object answered; a refusal rejects with an `ApiError`. */
export async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { ...authorization(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  return jsonOf<T>(response);
}

/**
 * Asks the server to test one saved connection, by the id of its card. The test reads one small thing and changes nothing;
 * it can take as long as the connection takes to answer, which the server bounds. Rejects with an `ApiError`: 404 (this
 * workbench cannot test), 409 (another test is running), 400 (not a connection), 401 (signed out).
 */
export function testConnectionById(id: string, signal?: AbortSignal): Promise<UiConnectionTest> {
  return postJson<UiConnectionTest>("/api/connections/test", { id }, signal);
}

/** What this workbench can do with connections besides showing them; `/api/meta` says. */
export interface ConnectionCapabilities {
  /** Whether the forms, the review and the save work. */
  edit: boolean;
  /** Whether a draft that is not saved can be tested. */
  testDraft: boolean;
  /** Whether a git rule can be explained while it is typed (its sentence and examples come from the server). */
  explain: boolean;
}

/** The path that opens the form of a card (`id`), or of a new connection of a kind (`connector`). */
export function connectionFormPath(query: UiConnectionFormQuery): string {
  return `/api/connections/form?${"id" in query ? `id=${encodeURIComponent(query.id)}` : `connector=${encodeURIComponent(query.connector)}`}`;
}

/**
 * What a draft would change in the person's own jig.json, without writing anything. A refusal of the draft is an answer
 * with `problems`; a rejection is for what is wrong with the request (400, 401, 404, 413, 415).
 */
export function previewConnection(draft: UiConnectionDraft, signal?: AbortSignal): Promise<UiConnectionPreview> {
  return postJson<UiConnectionPreview>("/api/connections/preview", { draft }, signal);
}

/**
 * Writes the change a preview offered, by its token. Rejects with an `ApiError`: 403 (the file is not one to write),
 * 409 (the file changed since the review, or no longer loads), 410 (the review has ended), 404, 401.
 */
export function saveConnection(token: string, signal?: AbortSignal): Promise<UiConnectionSaved> {
  return postJson<UiConnectionSaved>("/api/connections/save", { token }, signal);
}

/** Tests a draft that is not saved, like `testConnectionById` tests a saved connection. Nothing is written. */
export function testConnectionDraft(draft: UiConnectionDraft, signal?: AbortSignal): Promise<UiConnectionTest> {
  return postJson<UiConnectionTest>("/api/connections/test-draft", { draft }, signal);
}

/**
 * Says a git rule in words: its sentence, the names that pass and those that do not, what is wrong with it, and how a name
 * tried against it fares. It reads and writes nothing. Rejects with an `ApiError`: 404 (this workbench cannot), 400, 401.
 */
export function explainGitRule(request: UiRuleExplainRequest, signal?: AbortSignal): Promise<UiRuleExplanation> {
  return postJson<UiRuleExplanation>("/api/connections/explain-git", { request }, signal);
}

/** What the server answers when a run was started, stopped or continued: the run as it stands, and something to know. */
export interface RunAnswer {
  run: UiRun;
  note?: string;
}

/** The runs, newest first, and whether the page may start, stop and reply now. A 404 means this workbench has no runs. */
export function getRuns(signal?: AbortSignal): Promise<UiRuns> {
  return getJson<UiRuns>("/api/runs", signal);
}

/** The path of one run with its last words and errors. */
export const runDetailPath = (id: string): string => `/api/runs/detail?id=${encodeURIComponent(id)}`;

/**
 * Checks a start and says what it would do, and gives the token that starts exactly that. Starts nothing. A refusal of the
 * request is an answer with `problems`; a rejection is for what is wrong with it (400, 401, 404, 413, 415).
 */
export function previewRun(request: UiRunRequest, signal?: AbortSignal): Promise<UiRunPreview> {
  return postJson<UiRunPreview>("/api/runs/preview", request, signal);
}

/** Starts what a review offered, by its token. Rejects with an `ApiError`: 409 (the daemon refused, or the profile changed), 410 (the review ended), 503 (no daemon), 404, 401. */
export function startRun(token: string, signal?: AbortSignal): Promise<RunAnswer> {
  return postJson<RunAnswer>("/api/runs/start", { token }, signal);
}

/** Stops a run that has not ended. Rejects with an `ApiError` for what the daemon refused. */
export function stopRun(id: string, signal?: AbortSignal): Promise<RunAnswer> {
  return postJson<RunAnswer>("/api/runs/stop", { id }, signal);
}

/** Continues a run that has ended, with `message` as what the agent is told. */
export function replyToRun(id: string, message: string, signal?: AbortSignal): Promise<RunAnswer> {
  return postJson<RunAnswer>("/api/runs/reply", { id, message }, signal);
}

/** What a successful setup answer carries (the server strips its internal `ok`). */
export type UiAgentSetupApplied = Omit<Extract<UiSetupResult, { ok: true }>, "ok">;

/**
 * Asks what setting up or removing this agent in that profile would change, writing nothing. A refusal is an answer
 * with `problems`; a rejection is for what is wrong with the request (400, 401, 404, 413, 415).
 */
export function previewAgentSetup(request: UiSetupRequest, signal?: AbortSignal): Promise<UiSetupPreview> {
  return postJson<UiSetupPreview>("/api/agents/preview", request, signal);
}

/**
 * Applies the setup a preview offered, by its single-use token. Rejects with an `ApiError`: 403 (jig.json is not one to
 * write or the folder is not usable), 409 (jig.json or a target file changed, or the result would not load), 410 (the
 * review ended), 404, 401.
 */
export function applyAgentSetup(token: string, signal?: AbortSignal): Promise<UiAgentSetupApplied> {
  return postJson<UiAgentSetupApplied>("/api/agents/apply", { token }, signal);
}


/** The questions that wait for the person here, and how many passkeys are registered. A 404 means this host has no approvals. */
export function getApprovals(signal?: AbortSignal): Promise<UiApprovals> {
  return getJson<UiApprovals>("/api/approvals", signal);
}

/**
 * Sends the person's answer to one question: a no, or a yes with the passkey assertion. The server only passes it on;
 * the gateway that asked verifies the signature. Rejects with an `ApiError`: 404 (no longer waiting), 409 (already
 * answered), 400 (not an answer the server takes), 401 (signed out).
 */
export async function answerApproval(answer: UiApprovalAnswer, signal?: AbortSignal): Promise<void> {
  const response = await fetch("/api/approvals/answer", {
    method: "POST",
    headers: { ...authorization(), "Content-Type": "application/json" },
    body: JSON.stringify(answer),
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => ({}))) as { error?: unknown };
  if (response.status === 401) forget();
  throw new ApiError(response.status, typeof body.error === "string" ? body.error : `The server answered ${response.status}.`);
}

export type StreamState = "connecting" | "live" | "offline" | "signed-out";

/** The events of a stream's text, and what is left over: `[name, data]` for each complete event. */
export function parseEvents(buffer: string): { events: [string, string][]; rest: string } {
  const events: [string, string][] = [];
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? "";
  for (const blockText of blocks) {
    let name = "message";
    const data: string[] = [];
    for (const line of blockText.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) name = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length > 0 || name !== "message") events.push([name, data.join("\n")]);
  }
  return { events, rest };
}

const SECTIONS: readonly UiSection[] = ["tickets", "trace", "status", "runs", "approvals"];

/** The sections an `update` event names. */
export function sectionsOf(data: string): UiSection[] {
  try {
    const value = JSON.parse(data) as { sections?: unknown };
    return Array.isArray(value.sections) ? SECTIONS.filter((section) => (value.sections as unknown[]).includes(section)) : [];
  } catch {
    return [];
  }
}

/**
 * Listens to `/api/events` until `signal` aborts, reconnecting with a growing pause. Calls `onUpdate` with the sections
 * that changed, and `onState` whenever the connection changes.
 */
export async function listen(
  onUpdate: (sections: UiSection[]) => void,
  onState: (state: StreamState) => void,
  signal: AbortSignal,
): Promise<void> {
  let pause = 1000;
  while (!signal.aborted) {
    onState("connecting");
    try {
      const response = await fetch("/api/events", { headers: authorization(), credentials: "omit", cache: "no-store", signal });
      if (response.status === 401) {
        forget();
        onState("signed-out");
        return;
      }
      if (!response.ok || response.body === null) throw new Error(String(response.status));
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const parsed = parseEvents(buffer);
        buffer = parsed.rest;
        for (const [name, data] of parsed.events) {
          if (name === "connected") {
            pause = 1000;
            onState("live");
            // What changed while the page was away is read again.
            onUpdate([...SECTIONS]);
          } else if (name === "update") onUpdate(sectionsOf(data));
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    onState("offline");
    await new Promise((resolve) => setTimeout(resolve, pause));
    pause = Math.min(pause * 2, 15_000);
  }
}
