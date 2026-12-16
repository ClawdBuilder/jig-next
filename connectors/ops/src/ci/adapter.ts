// What a CI system has to be able to do for the `ci` tool, and how an adapter says what it cannot. The tool knows eight
// actions. An adapter has a method for each one it supports and a row in its table of parameters for it, and no more:
// an action it has no row for is invalid input, and the message names the adapter. GitLab can retry a pipeline and
// Jenkins cannot, and the tool does not pretend otherwise.
//
// An adapter is made for one call (or one poll) of one service, so the sign-in, the signal that stops the call and the
// clock are in its hands, and nothing is kept between calls. There are two ways to wait for a run: `status` with
// `waitFor` waits in the call, and `watch` starts a background watch (watch-call.ts) of the kind in watch.ts, which is
// polled outside the session.
import type { JigApi, PollOutcome, Preview } from "@clawdbuilder/jig-protocol";
import type { GhState } from "../context.ts";
import type { Outcome } from "../values.ts";
import { InputError, shortList } from "../values.ts";
import type { CiSystem } from "./config.ts";
import type { CiService } from "./services.ts";
import type { ArtifactRule } from "./settings.ts";
import type { CiSpec, CiState } from "./watch.ts";

export const CI_ACTIONS = ["services", "status", "watch", "runs", "run", "log", "rerun", "trigger"] as const;
export type CiAction = (typeof CI_ACTIONS)[number];

/** The parameters of a call besides `action` and `service`, each checked. An action reads only its row's. */
export interface Params {
    /** A pull request number. */
    number?: number;
    branch?: string;
    sha?: string;
    /** A run: a GitHub workflow run, a GitLab pipeline or a Jenkins build number. */
    run_id?: number;
    required_only?: boolean;
    state?: string;
    limit?: number;
    job?: string;
    tail?: number;
    /** log: lines that contain this text, whatever its case. Never a regular expression. */
    grep?: string;
    failed_only?: boolean;
    /** trigger: the branch or tag to run on. */
    ref?: string;
    /** trigger: variables or build parameters, name to value. Only the ones the catalog's `ci.trigger.parameters` names. */
    parameters?: Readonly<Record<string, string>>;
    /** status: wait until the run, pipeline or build has finished. */
    waitFor?: "finished";
    /** status with waitFor: the longest wait, in seconds. */
    timeoutSec?: number;
    /** watch: what ends it. */
    until?: WatchUntil;
    /** watch with until "check": the name of the check, job or stage. */
    check?: string;
    /** watch: when it gives up. */
    timeoutMinutes?: number;
    /** watch: when it is said to be still waiting. */
    stallMinutes?: number;
}

/** What a `watch` waits for: the run and what it must pass, one named check, or the state of a pull request. */
export const WATCH_UNTIL = ["finished", "check", "merged", "approved"] as const;
export type WatchUntil = (typeof WATCH_UNTIL)[number];

export interface ActionRow {
    required?: readonly string[];
    optional?: readonly string[];
}

/** For each action an adapter supports, the parameters it takes. An action without a row is not supported. */
export type ActionTable = Readonly<Partial<Record<CiAction, ActionRow>>>;

/** What every `status` takes besides its own parameters: a wait for the run to finish, and how long. */
export const WAIT_PARAMETERS = ["waitFor", "timeoutSec"] as const;

/** What every `watch` takes besides what names the run. */
export const WATCH_PARAMETERS = ["until", "check", "timeoutMinutes", "stallMinutes"] as const;

/** A write, worked out before it is done: what the user sees, and the one send. */
export interface Plan {
    /** Carries a fingerprint, which the tool compares with the approved preview before it sends. */
    preview: Preview;
    /** Sends the request once. A reply that is lost is checked once and the request is never sent again. */
    send(): Promise<Outcome>;
}

/** What `status` hands back: the usual outcome, and whether there is anything left to wait for. */
export interface StatusOutcome extends Outcome {
    /** True when the run, pipeline or build is over. `ci status` with waitFor polls until it is. */
    finished: boolean;
    /** The seconds the CI system asked to wait between polls (GitHub's `X-Poll-Interval`), when it said. */
    pollSeconds?: number;
}

/** What an adapter needs from outside, besides the service it is made for. */
export interface CiContext {
    /** The Jig API of the call: it runs gh and sends the requests. */
    jig: JigApi;
    /** What the connector learned about the installed gh. */
    gh: GhState;
    /** The call's own signal: stopping the call stops its requests. */
    signal: AbortSignal | undefined;
    /** How long one request may take. Default: thirty seconds. */
    timeoutMs?: number;
    /** The clock. Default: the real one. */
    now: () => number;
    /** How often a watch polls, in seconds, at least. From `ops.watch.pollSeconds`. */
    pollSeconds: number;
    /** The rules for "the artifact is ready". */
    artifacts: readonly ArtifactRule[];
    /** The tag of every frame this call or poll makes: one for the whole result, so the model learns one marker. */
    tag: string;
}

export interface CiAdapter {
    status?(params: Params): Promise<StatusOutcome>;
    runs?(params: Params): Promise<Outcome>;
    run?(params: Params): Promise<Outcome>;
    log?(params: Params): Promise<Outcome>;
    rerun?(params: Params): Promise<Plan>;
    trigger?(params: Params): Promise<Plan>;
    /** One poll of a watch of this system. A throw is a failed poll; the engine counts three and pauses. */
    poll(spec: CiSpec, previous: CiState | undefined): Promise<PollOutcome<CiState>>;
}

/** What is known of an adapter without making one: its name, and the actions and parameters it supports. */
export interface CiSystemInfo {
    system: CiSystem;
    /** How a message names it: `GitHub Actions`. */
    label: string;
    table: ActionTable;
    /** What a `watch` of it can wait for. */
    until: readonly WatchUntil[];
    /** Makes the adapter for one call of one service. */
    create(service: CiService, context: CiContext): CiAdapter;
}

/** The actions an adapter supports, in the tool's order. */
export function supportedActions(table: ActionTable): CiAction[] {
    return CI_ACTIONS.filter((action) => table[action] !== undefined);
}

/** `ci status {service, number?, branch?}`: what a call to an action of this adapter looks like. */
export function usage(action: CiAction, row: ActionRow): string {
    const names = ["service", ...(row.required ?? []), ...(row.optional ?? []).map((name) => `${name}?`)];
    return `Usage: ci ${action} {${names.join(", ")}}`;
}

/** The row of an action, or an InputError that names the adapter and lists what it can do. */
export function rowOf(info: CiSystemInfo, service: string, action: CiAction): ActionRow {
    const row = info.table[action];
    if (row !== undefined) return row;
    throw new InputError(
        `ci ${action}: ${info.label} (${service}) does not support ${action}. ` +
            `It supports: ${shortList(supportedActions(info.table))}`,
    );
}
