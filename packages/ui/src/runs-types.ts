// Runs on the workbench: the agents the Jig daemon started, what the page may do about them, and the shapes of the
// requests and answers of the `/api/runs*` routes. Plain JSON, sent to the page as it is; the page imports these types.

/** How a run stands. `finished` is the daemon's `completed`; the rest are its words. */
export type UiRunState = "starting" | "running" | "finished" | "failed" | "stopped";

/** One run: one agent the daemon started on one ticket in one checkout. */
export interface UiRun {
    /** The run's id, a lower-case UUID. */
    id: string;
    agent: string;
    ticket: string;
    state: UiRunState;
    /** Why it ended other than by finishing, in the daemon's short code (`stopped`, `no-init`, `error_max_turns`, ...). */
    reason?: string;
    /** The checkout's real top-level folder. */
    checkout: string;
    /** The branch it was on when the run started. */
    branch?: string;
    createdAt: string;
    startedAt?: string;
    endedAt?: string;
    /** What the agent said the run cost, when it said. */
    costUsd?: number;
    /** The run this one continues. */
    resumedFrom?: string;
    /** Whether Reply can continue it: it has ended and its agent kept a session. */
    canReply: boolean;
}

/** One run with what `jig runs show` adds to it. */
export interface UiRunDetail {
    run: UiRun;
    /** What the launcher needs to start the agent the same way again, such as `claudeConfigDir`, the profile it used. */
    profile: Record<string, string>;
    session?: string;
    exitCode?: number;
    exitSignal?: string;
    usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; turns: number; costUsd: number };
    /** How many of the agent's calls Jig's rules refused. */
    denials?: number;
    /** The agent's last words, redacted, as `jig runs show` prints them. Left out when none were kept. */
    summary?: string;
    /** Its errors, redacted, one line each. */
    errors: string[];
}

/** Whether the page may start, stop and reply to runs now. A daemon that serves it or can be reached says yes. */
export type UiRunsControl =
    | {
          available: true;
          /** The agent a start uses. */
          agent: string;
          /** Something to know, such as a daemon of another version. */
          note?: string;
      }
    | { available: false; reason: string };

/** What `GET /api/runs` answers. */
export interface UiRuns {
    /** Newest first, at most 200. */
    runs: UiRun[];
    /** Whether there are runs the list leaves out. */
    more: boolean;
    /** The checkouts earlier runs used, newest first: quick picks for a start. */
    checkouts: string[];
    control: UiRunsControl;
    /** How long after a run ended its conversation is still in the agent's cache; a reply after that sends it all again. */
    cacheMs: number;
    /** What every command shown needs when `jig.json` is not in the usual place (`--config-dir <dir>`). */
    configFlag?: string;
}

/** What the page asks to start: checked in shape by the server, in meaning by the controller and the daemon. */
export interface UiRunRequest {
    /** A ticket key, as `canonicalTicketKey` writes it. */
    ticket: string;
    /** The checkout's folder: an absolute path, or one that starts with `~/`. */
    repo: string;
    /** The first message. Left out, the agent is told to work on the ticket following its workflow. */
    prompt?: string;
}

/** What a start will do, as the confirm step says it. */
export interface UiRunPlan {
    agent: string;
    ticket: string;
    /** The folder the daemon is asked to work in. */
    checkout: string;
    /** The first message, when the person wrote one. */
    message?: string;
    /** The agent's profile folder, and where that choice came from. */
    profile: { dir: string; from: string };
    /** What happens, one plain sentence each. */
    will: string[];
}

/** What a request to start came to: a plan with the single-use token that starts exactly it, or why not. */
export interface UiRunPreview {
    problems: string[];
    plan?: UiRunPlan;
    /** Single use, short lived, and only for this ticket, checkout and message. Present when there is no problem. */
    token?: string;
}

/** What starting, stopping or replying came to: the run as it stands, or a refusal in words a person can read. */
export type UiRunResult =
    | { ok: true; run: UiRun; note?: string }
    | { ok: false; status: 400 | 404 | 409 | 410 | 500 | 503; message: string };

/**
 * What the page can do about runs. The CLI builds it, because starting, stopping and resuming go to the Jig daemon, which
 * this package never imports. Listing and detail read the daemon's files; the rest ask the daemon, the same way `jig work`
 * and `jig runs` do, so the same refusals apply. The server calls it only for a request that carried a session, and only
 * with values of the right shape. None of the methods reject for what the daemon refuses: that is `ok: false` or `problems`.
 */
export interface UiRunsController {
    list(): UiRuns | Promise<UiRuns>;
    /** One run with its summary; undefined when there is no such run. */
    detail(id: string): UiRunDetail | undefined | Promise<UiRunDetail | undefined>;
    /** Stops a run that has not ended. */
    stop(id: string): UiRunResult | Promise<UiRunResult>;
    /** Continues a run that has ended, with `message` as the prompt: `jig runs resume`. */
    reply(id: string, message: string): UiRunResult | Promise<UiRunResult>;
    /** Checks a start and says what it would do, starting nothing. */
    preview(request: UiRunRequest): UiRunPreview | Promise<UiRunPreview>;
    /** Starts what a preview offered, if it is still good. The token is spent whatever comes of it. */
    start(token: string): UiRunResult | Promise<UiRunResult>;
}
