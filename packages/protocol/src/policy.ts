// How a call is classified and decided: environments, effects, decisions, what a tool declares about itself, the rules from
// configuration, the gates that may make a decision stricter, and the events that announce what was decided.

/** Where a call acts. `local`, `external` and `production` are built in. A company plugin adds its test
 *  environments (such as `staging`) through `config.addEnvironments`, and a tool may name a target in its own
 *  terms (such as `prod`) as long as configuration knows that name. An unknown name counts as production. */
export type EnvironmentName = string;

/** The kind of an environment decides its default rules. */
export type EnvironmentKind = "local" | "external" | "test" | "production";

/** One environment as `environments.list()` gives it. */
export interface EnvironmentInfo {
    name: EnvironmentName;
    kind: EnvironmentKind;
    /** Who defined it: Jig itself, your `jig.json`, or a company plugin. When a later definition made it production, the one
     *  that did. */
    source: "built-in" | "personal" | "company";
}

export interface EnvironmentConfig {
    kind: "test" | "production";
    /** Mask results from this test environment too. Production is always masked. */
    mask?: boolean;
}

export type Effect = "read" | "write";

export type Decision = "allow" | "ask" | "deny";

/** Who made a call: the agent (the default for every call), a workflow that runs it when a ticket enters a stage, or a
 *  person who asked for it in the workbench (the "Test connection" button, a read). The runtime sets it from where the
 *  call came from; a call's input never says, so an agent cannot claim to be a workflow or a person. */
export type CallOriginName = "agent" | "workflow" | "person";

/** Where a decision came from. */
export type DecisionSource = "floor" | "rule" | "session" | "tool" | "table" | "unknown" | "gate";

/** Which screen asks the user: a one-line dialog, a scrollable review screen, a form, or the workbench (`jig ui`). */
export type ApprovalKind = "dialog" | "review" | "form" | "workbench";

/** What one call does, as its tool declares it. */
export interface CallClass {
    /** The action, for tools with several (`git` `push`). Omitted for single-action tools. */
    action?: string;
    environment: EnvironmentName;
    effect: Effect;
    /** A stricter default than the rules table, such as `ask` for `git restore`. Never looser. */
    atLeast?: "ask" | "deny";
    /** Always asks; no rule or session allow lowers it, and a rule may deny it. */
    always?: "ask";
    /** The screen this call uses when it asks. Default: the review screen when the preview has a body,
     *  otherwise a dialog. */
    approval?: ApprovalKind;
}

/** What the user sees when a call asks. */
export interface Preview {
    /** One line: what will happen. */
    summary: string;
    /** Long text for the review screen: a diff, a pull request body, a list of commits. */
    body?: string;
    format?: "markdown" | "diff" | "text";
    /** A page the tool rendered itself, such as Jira wiki markup turned into HTML, opened with `o` instead of the
     *  page jig-core would make from `body`. jig-core writes it with a policy that blocks scripts and network
     *  requests, so the page can only show. */
    html?: string;
    /** A digest of what was shown. The tool reads the approved preview with `approvedPreview()` and refuses to
     *  run if what it would do now has a different digest ("changed since the preview"). */
    fingerprint?: string;
    /** The words on the three buttons of a dialog, when the usual ones (`Allow`, `Allow for this session`, `Decline`)
     *  would mislead: "This exact command, this session" says what the session answer covers. */
    answers?: { allow?: string; session?: string; decline?: string };
}

/** A Jig tool's description of itself, given to jig-core once per load with `declareTool`. */
export interface ToolDeclaration {
    /** The tool's name as registered with Pi. */
    tool: string;
    /** The plugin that registered it, for records and `/jig rules`. */
    plugin: string;
    /** Classifies one call from its input. Pure and fast: it runs before every call. Returning undefined makes
     *  the call unknown, and an unknown call asks. Throwing a `TypeError` says the input is invalid: jig-core
     *  blocks the call with its message and does not ask. `cwd`, the call's working folder, may be ignored. */
    classify(input: Readonly<Record<string, unknown>>, cwd?: string): CallClass | undefined;
    /** Builds what the user sees before a call that asks. Read-only work only. Throwing a `TypeError` says the
     *  input is invalid: jig-core blocks the call with its message and does not ask. Any other failure shows
     *  "preview unavailable" and still asks. `cwd` is the working folder of the call, as for `classify`. */
    preview?(input: Readonly<Record<string, unknown>>, signal: AbortSignal, cwd?: string): Promise<Preview>;
    /** True when the tool masks its own production results, so jig-core's backstop leaves them alone. */
    masksOwnResults?: boolean;
    /** For a tool Pi ships, such as `bash`, that a plugin classifies only in part: `classify` answers for the calls it
     *  knows and returns undefined for the rest, which then go on to the classification rules and the built-in defaults
     *  instead of becoming unknown. */
    extendsDefaults?: boolean;
    /** Inputs that show `/jig rules` the actions this tool picks from its input rather than from an `action` parameter,
     *  by action name: `{ outside: { outside: true, reason: "x" } }`. Used only to display the rules. */
    examples?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** Facts a tool adds to its own record: a few named numbers, flags or short codes, never free text.
 *  Strings longer than 64 characters are dropped. */
export type Facts = Readonly<Record<string, number | boolean | string>>;

/** A rule from configuration, most specific first. The floor is checked when rules load: a rule that would
 *  lower it is refused with the file and key named. */
export interface Rule {
    tool: string;
    action?: string;
    environment?: EnvironmentName;
    effect?: Effect;
    /** A pattern for the `command` the call carries (a `bash` command), where `*` stands for any run of characters that
     *  holds no `;`, `&`, `|`, `<`, `>`, backquote, `$(` or line break, so an allowed command cannot carry another. A call
     *  with no `command` never matches a rule that has one. */
    command?: string;
    /** Applies only to calls made by this origin. Left out, a rule applies to every call, as it always did; a rule
     *  with `"workflow"` lets a person allow what a workflow runs without allowing the agent the same tool. */
    origin?: CallOriginName;
    decision: Decision;
    approval?: ApprovalKind;
}

/** Classifies calls to a tool Jig did not write, from one of its parameters. */
export interface ClassifyRule {
    tool: string;
    action?: string;
    param: string;
    /** Matches the parameter exactly. Give `value` or `pattern`. */
    value?: string;
    /** A regular expression the parameter must match. */
    pattern?: string;
    environment: EnvironmentName;
    effect: Effect;
}

/** One path that Pi's file tools must not touch, as `protectedPaths.list()` gives it. */
export interface ProtectedPathInfo {
    /** Absolute, as it is matched. */
    path: string;
    /** For messages: the path with the home folder written as `~`. */
    shown: string;
    /** `secret` is neither read nor written; `guarded` can be read but not written. */
    kind: "secret" | "guarded";
    /** Where the entry came from: the built-in list, your `jig.json`, or a company plugin. */
    source: "default" | "personal" | "company";
    /** A write asks the person instead of being refused: a toolchain folder that runs later. */
    ask?: boolean;
}

/**
 * A call as a gate sees it, after the rules have decided. Frozen: a gate looks and does not change what runs.
 */
export interface GateCall {
    toolCallId: string;
    tool: string;
    action?: string;
    environment: EnvironmentName;
    environmentKind: EnvironmentKind;
    effect: Effect;
    /** What has been decided so far. A call that is already denied is not shown to gates. */
    decision: "allow" | "ask";
    /** The call's input, as the model sent it. */
    input: Readonly<Record<string, unknown>>;
    /** Pi's working folder: where a relative path starts. */
    cwd: string;
    /** For Pi's `write` and `edit`: the absolute path the call acts on, as written once `~` and `..` are resolved, and
     *  with every link followed (the same path twice when there is no link). Empty for every other tool. */
    paths: readonly string[];
}

/** What a gate may answer: stricter, never looser. */
export interface GateVerdict {
    decision: "ask" | "deny";
    /** One line for the model and the user: why. It names the condition and what fixes it. */
    reason: string;
}

/**
 * A check a plugin registers with `gates.register`. jig-core asks every gate about each call once the rules have decided,
 * and a gate can only make the decision stricter: an `allow` becomes an `ask` or a `deny`, an `ask` becomes a `deny`.
 */
export interface Gate {
    /** Unique: registering the same name again replaces the gate. */
    name: string;
    /** The plugin that registered it, for `/jig`. */
    plugin: string;
    /** Answers nothing to leave the decision as it is. Throwing, or taking more than 10 seconds, denies the call. */
    check(call: GateCall, signal: AbortSignal): GateVerdict | undefined | Promise<GateVerdict | undefined>;
}

export interface DecisionEvent {
    toolCallId: string;
    tool: string;
    action?: string;
    environment: EnvironmentName;
    environmentKind: EnvironmentKind;
    effect: Effect;
    decision: Decision;
    /** Where the decision came from. */
    source: DecisionSource;
    /** Set when a gate asked or denied this call: the gate's name. */
    gate?: string;
    /** Set when the call asked. */
    answer?: "allow" | "allow-session" | "decline";
}

/** A stage move announced on Pi's event bus. Text-free: names and a time, never notes or evidence. */
export interface StageDoneEvent {
    ticket: string;
    workflow: string;
    /** Null for `start`, which has no earlier stage. */
    from: string | null;
    to: string;
    at: string;
    /** True when `to` is the workflow's last stage. */
    last: boolean;
    /** How the move happened. */
    via: "start" | "advance" | "back";
}

/**
 * A review the person approved in the review page with a verified passkey. Text-free: names, paths, commits and file paths,
 * never a comment or the diff. Anyone in the runtime can publish an event, so a listener checks the payload's shape.
 */
export interface ReviewApprovedEvent {
    reviewId: string;
    /** What the diff covered: `branch` is everything since the branch left its mainline. */
    scope: "branch" | "staged" | "unstaged";
    /** The ticket whose bound repositories the review covered. */
    ticket?: string;
    /** Every repository the review covered: its real top folder, the name the review showed, and its HEAD then. */
    repos: Array<{ root: string; name: string; head?: string }>;
    /** Repository root to the exact commit the approval vouches for. Empty when it vouches for no commit: a review of
     *  uncommitted changes, a tree with changes beside the commits, or code that moved after the person looked. */
    covered: Record<string, string>;
    /** The files of the approved diff, each prefixed with its repository's name when the review covered several. */
    files: string[];
    /** `passkey`: a WebAuthn assertion bound to the diff shown; `confirm`: the person's yes in the agent session. */
    method: "passkey" | "confirm";
}

/**
 * A ticket's workflow state as the workflow connector writes it to `<stateDir>/workflows/<KEY>/workflow.json`, for
 * readers that are not the connector (such as `jig ui`). Read-only: only the workflow connector writes the file, and a
 * reader checks each field, since an entry it cannot read is dropped by the connector too. Version 1.
 */
export interface WorkflowStateFile {
    version: 1;
    ticket: string;
    /** The workflow's name: its definition is `<name>.json` in a workflow folder, and is not copied here. */
    workflow: string;
    startedAt: string;
    stage: string;
    stageSince: string;
    /** The SHA-256 of `notes.md` when the stage began; null when there was none. */
    notesAtStage: string | null;
    /** The real paths of the bound repositories. */
    repos: readonly string[];
    planApproved?: { fingerprint: string; at: string; scenarios: number };
    /** By repository root. */
    tests: Readonly<Record<string, WorkflowTestResult>>;
    /** By repository root. */
    reviews: Readonly<Record<string, WorkflowReviewResult>>;
    /** By scenario number. */
    scenarios: Readonly<Record<string, WorkflowScenarioResult>>;
    /** By repository root. */
    pullRequests: Readonly<Record<string, WorkflowPullRequestReading>>;
    /** What the issue tracker last said about the ticket. Absent until a read has worked, and in files an older connector
     *  wrote. */
    ticketStatus?: WorkflowTicketStatus;
    /** The calls the stage ran when the ticket last entered it. Absent until a stage has some, and in files an older
     *  connector wrote. */
    onStart?: WorkflowOnStartRun;
    history: readonly WorkflowMove[];
}

/** What a stage's `onStart` calls came to, the last time a ticket entered it. */
export interface WorkflowOnStartRun {
    stage: string;
    at: string;
    results: readonly WorkflowOnStartResult[];
}

/** One `onStart` call and how it ended: `ran`; `refused` (a rule, the floor or a gate said no); `declined` (the person
 *  did not say yes); `failed` (the tool ran and failed); `skipped` (it was not made, such as a value the person has not
 *  set). `text` is one short line. */
export interface WorkflowOnStartResult {
    tool: string;
    action: string;
    outcome: "ran" | "refused" | "declined" | "failed" | "skipped";
    text: string;
}

/** A test run of one repository, at the commit HEAD was at when it began. */
export interface WorkflowTestResult {
    head: string;
    passed: boolean;
    exitCode: number | null;
    command: string;
    ranAt: string;
    /** One line: how it ended, and where it ran. */
    summary: string;
    clean: boolean;
    sandboxed: boolean;
    /** Lines in the output Jig kept from the run (the tail of a long one); 0 when it printed nothing. Absent in older
     *  records. */
    outputLines?: number;
    java?: string;
}

/** A person's approval of a repository's change, at the exact commit they were shown. */
export interface WorkflowReviewResult {
    head: string;
    branch?: string;
    at: string;
    summary?: string;
}

export interface WorkflowScenarioResult {
    status: "pass" | "fail" | "waived";
    /** The hash of the scenario's text when it was recorded. */
    hash: string;
    evidence?: string;
    reason?: string;
    at: string;
    /** Where the result came from, when recorded by Jig; absent in older records. */
    source?: "agent" | "person" | "tool";
    /** Each bound repository's HEAD when the result was recorded; absent in older records. */
    heads?: Readonly<Record<string, string>>;
}

/** The last reading of a repository's pull request. */
export interface WorkflowPullRequestReading {
    at: string;
    branch: string;
    head: string;
    pr?: {
        number: number;
        /** `OPEN`, `CLOSED` or `MERGED`, as `gh` says it. */
        state: string;
        isDraft: boolean;
        url: string;
        headRefOid: string;
        /** When it was merged, for a `MERGED` pull request. */
        mergedAt?: string;
    };
    checks?: { pass: number; fail: number; pending: number; skipped?: number; total: number };
    error?: string;
}

/** The ticket's status as the issue tracker last said it, kept in the workflow state. */
export interface WorkflowTicketStatus {
    /** When `name` and `category` were read: the last read that worked. */
    at: string;
    /** The status as the tracker names it, such as `In Progress` or `Closed`. Names differ by site. */
    name: string;
    /** The status category's key: `new`, `indeterminate` or `done`. What a condition compares, since names differ. */
    category: string;
    /** Why the latest read failed. `name` and `category` are then from an earlier read; the next read that works clears it. */
    error?: string;
}

/** One stage move of a ticket's workflow. */
export interface WorkflowMove {
    at: string;
    via: "start" | "advance" | "back";
    from: string | null;
    to: string;
}

/** Events jig-core publishes on Pi's event bus (`pi.events`). */
export const JIG_EVENTS = {
    /** After every decision on a call. Payload: `DecisionEvent`. */
    decision: "jig:decision",
    /** When a watch ends. Payload: `WatchDoneEvent`. */
    watchDone: "jig:watch-done",
    /** After a workflow moves: start, advance or back. Payload: `StageDoneEvent`. */
    stageDone: "jig:stage-done",
    /** After a review is approved in its page. Payload: `ReviewApprovedEvent`. */
    reviewApproved: "jig:review-approved",
} as const;
