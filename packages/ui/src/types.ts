// What the workbench shows and where it comes from. The server knows no file of Jig's: everything it serves comes
// through a `UiSource` it is given, so `jig ui` gives one built from the CLI's readers and a later `jig serve` can give a
// richer one. Every shape here is plain JSON, sent to the page as it is. The page (`web/`) imports these types.
import type {
    DoctorLine,
    RecordLine,
    UsageReport,
    WorkbenchAssertion,
    WorkbenchChoice,
    WorkbenchQuestion,
} from "@clawdbuilder/jig-protocol";
import type { UiRunsController } from "./runs-types.ts";
import type { UiAgentProfileInfo, UiSetupController } from "./setup-types.ts";

export type {
    UiRun,
    UiRunDetail,
    UiRunPlan,
    UiRunPreview,
    UiRunRequest,
    UiRunResult,
    UiRuns,
    UiRunsControl,
    UiRunsController,
    UiRunState,
} from "./runs-types.ts";
export type {
    UiAgentProfileInfo,
    UiSetupChange,
    UiSetupController,
    UiSetupJigChange,
    UiSetupNextSteps,
    UiSetupPreview,
    UiSetupProfile,
    UiSetupRequest,
    UiSetupResult,
} from "./setup-types.ts";

/** The parts of the page that a change can touch, each with its own fingerprint. */
export type UiSection = "tickets" | "trace" | "status" | "runs" | "approvals";

/** The sections a `UiSource` fingerprints. The approvals are not one: the server reads those itself. */
export type UiSourceSection = Exclude<UiSection, "approvals">;

/**
 * A cheap fingerprint of each section: when one changes, the page reloads that section. `runs` is left out by a source that
 * has no runs.
 */
export type UiRevision = Readonly<Record<Exclude<UiSourceSection, "runs">, string>> & { readonly runs?: string };

export interface UiOverview {
    /** The time the overview was made, ISO 8601. */
    generatedAt: string;
    configFile: string;
    configProblems: number;
    stateDir: string;
    ticketsDir: string | null;
    tickets: { active: number; withWorkflow: number };
    holds: number;
    /** A problem reading the holds file: then every call but a read is held. */
    holdsProblem?: string;
    agents: { detected: number; names: string[] };
    today: { date: string; calls: number; decisions: number; blocked: number; errors: number; turns: number };
}

export interface UiHold {
    ticket: string;
    workflow: string;
    stage: string;
    until: string;
    calls: readonly string[];
    repos: readonly string[];
}

export interface UiTicketFileEntry {
    /** Relative to the ticket's folder, with "/" between folders. */
    name: string;
    size: number;
    updatedAt: string;
}

export interface UiRepoStatus {
    /** The repository's real path. */
    root: string;
    name: string;
    tests?: { passed: boolean; head: string; ranAt: string; summary: string; outputLines?: number };
    review?: { head: string; at: string };
    pullRequest?: {
        number?: number;
        state?: string;
        isDraft?: boolean;
        url?: string;
        checks?: { pass: number; fail: number; pending: number; skipped?: number; total: number };
        error?: string;
    };
}

export interface UiScenario {
    id: string;
    status: "pass" | "fail" | "waived";
    at: string;
    /** Where the result came from, when Jig recorded it. */
    source?: "agent" | "person" | "tool";
    /** Each bound repository's HEAD when the result was recorded. */
    heads?: Readonly<Record<string, string>>;
    evidence?: string;
    reason?: string;
}

export interface UiTicket {
    key: string;
    workflow?: {
        name: string;
        stage: string;
        stageSince: string;
        startedAt: string;
        /** The workflow's stages in order, when its definition could be read. */
        stages: string[];
        planApproved?: { at: string; scenarios: number };
        history: { at: string; via: string; from: string | null; to: string }[];
    };
    /** Why the workflow state could not be read, when it could not. */
    problem?: string;
    /**
     * What the issue tracker last said about the ticket, as the workflow connector stored it. `category` is the tracker's
     * status category key (`new`, `indeterminate` or `done`); `at` is when `name` and `category` were read, and `error`
     * why the latest read failed (they are then from an earlier one). Absent until a read has worked, and without Jira.
     */
    ticketStatus?: { name: string; category: string; at: string; error?: string };
    holds: UiHold[];
    repos: UiRepoStatus[];
    scenarios: UiScenario[];
    /** `.md` and `.txt` files in the ticket's folder, at most 100. */
    files: UiTicketFileEntry[];
    /** True when the folder holds more files than are listed. */
    moreFiles?: boolean;
}

export interface UiTickets {
    ticketsDir: string | null;
    /** The Jira site's https address from jig.json's `jira` section, with no "/" at the end, when it has one: each ticket
     *  links to its issue there. */
    jiraSite?: string;
    tickets: UiTicket[];
    /** Holds of tickets that have no state file or folder. */
    holds: UiHold[];
    holdsProblem?: string;
}

export interface UiTicketFile {
    name: string;
    content: string;
    size: number;
    updatedAt: string;
}

export type UiRecordKind = "call" | "decision" | "turn" | "settings";

export interface UiTraceQuery {
    /** UTC days, today included: 1 to 365. */
    days: number;
    /** The newest records to send. */
    limit: number;
    agent?: string;
    kind?: UiRecordKind;
    session?: string;
    onlyBlocked?: boolean;
    /** Text the tool, action, agent, reason or error holds. */
    search?: string;
}

export interface UiTraceSummary {
    total: number;
    calls: number;
    decisions: number;
    blocked: number;
    errors: number;
    turns: number;
    /** Changes of the person's settings from the workbench. */
    settings: number;
    agents: Record<string, number>;
    /** Over the calls that say how long they took. */
    durationMs: { p50: number | null; p95: number | null };
}

export interface UiTrace {
    days: number;
    /** Over every matching record, whatever the limit. */
    summary: UiTraceSummary;
    /** The newest matching records, newest first. */
    records: RecordLine[];
    /** Files that are there and were not read: too large, or unreadable. */
    skippedFiles: string[];
    skippedLines: number;
}

/** A command the person runs in their own terminal: the page changes nothing. */
export interface UiCommand {
    label: string;
    command: string;
}

export type UiPinState = "pinned" | "unpinned" | "drifted" | "unreadable";

export interface UiUpstream {
    name: string;
    environment?: string;
    pinMode: "strict" | "tofu";
    pin: { state: UiPinState; hash?: string; tools?: number; pinnedAt?: string };
    commands: UiCommand[];
}

export interface UiConnector {
    name: string;
    /** `built-in` ones ship in the gateway; `configured` ones are loaded from the `connectors` section. */
    origin: "built-in" | "configured";
    module?: string;
    description?: string;
}

export interface UiAgent {
    agent: string;
    detected: boolean;
    version?: string;
    configDir?: string;
    detail?: string;
    problem?: string;
    /** True when this state folder records a setup for this agent (so the page offers Update setup and Remove setup). */
    setUp?: boolean;
    /** The separate and usual profile folders, what jig.json remembers, and any company lock. */
    profile?: UiAgentProfileInfo;
}

export type UiDoctorLine = DoctorLine & { agent?: string };

/**
 * What a secret reference points at, found by looking and never by resolving it: an environment lookup or a `stat`, no
 * program and no read. `found` and `missing` are for `pass:` and `file:`, `set` and `not-set` for `env:`,
 * `declared` and `not-declared` for `cmd:`; `not-checked` is `op://` and `keychain:`, which only a test can reach;
 * `backend-off` is a reference to a backend that `secrets.backends` does not turn on.
 */
export interface UiSecretState {
    /** The reference as shown: a URL in it has no user info, and long text is cut. */
    reference: string;
    /** `pass`, `env`, `keychain`, `op`, `cmd` or `file`. */
    backend: string;
    state: "found" | "missing" | "set" | "not-set" | "declared" | "not-declared" | "not-checked" | "backend-off";
}

/** One setting, down to its leaf. A secret is never in `text`: a reference is shown as itself, anything else that
 *  looks like a credential as a note that it is hidden. */
export interface UiSettingValue {
    /** Dotted, from the section: `connections.staging.uri`. A list of plain values is one value; a list of objects is
     *  indexed (`rules.0.tool`). `…` is a note, not a setting: it is the last value of a row that holds more than 40,
     *  or the only value of the last row of a section that has more than 60, and its `text` says how many were left out. */
    path: string;
    text: string;
    /** `company`: an extended file gave it. `yours`: your own `jig.json`. `yours-over-company`: both say it, and
     *  differ. Of the note that a row was cut: the origin of the first value left out. */
    origin: "company" | "yours" | "yours-over-company";
    /** Present when `text` is a secret reference. */
    secret?: UiSecretState;
    /** True when a company file locks this value (or the section or key it sits under): your own file may not set it. */
    locked?: boolean;
}

/** One line of the Connections page: a key of the section, or one entry of a map of named entries
 *  (`connections.staging`). At most 40 values. */
export interface UiConnectionRow {
    path: string;
    values: UiSettingValue[];
}

export interface UiConnectionSection {
    /** The key of `jig.json` (`mongo`, `git`). */
    name: string;
    /** The built-in connector that reads it, when one does (`git-forge` for `git`). */
    connector?: string;
    /** At most 60. */
    rows: UiConnectionRow[];
    /** What is wrong with what is shown, never quoting a value. */
    problems: string[];
}

/** One environment the loaded settings define, with the kind that decides what a call in it may do. */
export interface UiEnvironment {
    name: string;
    kind: "local" | "external" | "test" | "production";
    /** Whether results from it go through the mask backstop (production and an environment set to mask). */
    masked: boolean;
}

/** The three rules of the `git` section that say how things are named. */
export type UiRuleName = "branchName" | "commitMessage" | "prTitle";

/** One naming rule as the page shows it: in a sentence, with names that pass and names that do not. */
export interface UiGitRuleView {
    name: UiRuleName;
    /** `template`: written as a template. `custom`: a regular expression written by hand. `invalid`: set, and cannot be read. */
    kind: "template" | "custom" | "invalid";
    /** The rule in one plain sentence; "Custom pattern" for a custom one; empty for one that cannot be read. */
    sentence: string;
    /** Made from a template: two or three that pass and one or two that do not. None for a custom pattern. */
    pass: string[];
    fail: string[];
    /** The regular expression of a custom pattern. */
    pattern?: string;
    /** The rule as the section writes it, for trying a name against it; left out when it cannot be read. */
    value?: unknown;
    /** Why a rule cannot be read, one message each; empty when it can. */
    problems: string[];
    origin: UiSettingValue["origin"];
    /** True when a company file locks it. */
    locked?: boolean;
}

/** A list of the `git` section (ticket keys, protected branches) with where it came from. */
export interface UiGitList {
    items: string[];
    origin: UiSettingValue["origin"];
    locked?: boolean;
    /** Why the list cannot be read, when it cannot. */
    problem?: string;
}

/** What the page shows of the `git` section besides plain values: the rules in words, the lists, the accounts. The
 *  page cannot read rules itself (the bundle holds no policy code), so the CLI says them. */
export interface UiGitView {
    ticketKeys?: UiGitList;
    protected?: UiGitList;
    /** The rules that are set, in the order branch, commit message, pull request title. */
    rules: UiGitRuleView[];
    /** Which `gh` account a remote is used with: yours first, then the company's; the first match wins. */
    accounts: { remote: string; account: string; origin: UiSettingValue["origin"]; locked?: boolean }[];
}

/** What the page asks to have explained while a rule is typed: the rule's value (a template object, or a custom pattern as
 *  text), the ticket keys it may use, and optionally a name or message to try. Unchecked: the source checks it. */
export interface UiRuleExplainRequest {
    name: UiRuleName;
    value: unknown;
    ticketKeys: unknown;
    attempt?: string;
}

/** The answer: the sentence and examples of what can be read so far, why a part cannot, and how an attempt fares. */
export interface UiRuleExplanation {
    sentence?: string;
    pass: string[];
    fail: string[];
    /** For a branch rule: for each format, why it cannot be read, or null. */
    formatProblems?: (string | null)[];
    problem?: string;
    tried?: { fits: boolean; words: string };
}

/** The settings sections that connectors read, with where each value came from. Not `upstreams`, `connectors` or
 *  `skills`, which the plugins show. */
export interface UiConnections {
    sections: UiConnectionSection[];
    /** The `git` section's rules said in words, when the section is set. Missing from a CLI older than the page. */
    git?: UiGitView;
    /** Every environment that is defined, the built-in ones first, so that the page can say what a connection's
     *  environment allows. A name that is not in the list counts as production. Missing from a CLI older than the page. */
    environments?: UiEnvironment[];
}

export interface UiStatus {
    generatedAt: string;
    configFile: { path: string; exists: boolean; source: string };
    extendsFiles: string[];
    problems: string[];
    stateDir: string;
    ticketsDir: string | null;
    secretBackends: string[];
    agents: UiAgent[];
    doctor: UiDoctorLine[];
    connectors: UiConnector[];
    connectorProblems: string[];
    upstreams: UiUpstream[];
    upstreamProblems: string[];
    skills: {
        /** `origin`: `built-in` for a built-in connector's skill that `jig.json` does not name; `configured` for one it
         *  names. Missing from an older CLI. */
        sources: { name: string; path: string; origin?: "built-in" | "configured" }[];
        overlays: { skill: string; displayName: string; path: string }[];
        problems: string[];
    };
    commands: UiCommand[];
    /** Missing from a CLI older than the page: the page then says to update. */
    connections?: UiConnections;
}

/**
 * Where everything the workbench shows comes from. Each method may answer at once or with a promise. The server calls
 * them only for a request that carried a valid session, and never with input it has not checked.
 */
/** What the agents cost in one UTC month: the report `jig usage --format json` prints, so the two always agree. */
export type UiUsage = UsageReport;

export interface UiSource {
    overview(): UiOverview | Promise<UiOverview>;
    tickets(): UiTickets | Promise<UiTickets>;
    /** One file of a ticket's folder. Throws a `UiFileError` (`readConfinedTextFile`) when it cannot be shown. */
    ticketFile(key: string, name: string): UiTicketFile | Promise<UiTicketFile>;
    trace(query: UiTraceQuery): UiTrace | Promise<UiTrace>;
    /**
     * What the agents cost in one month, `YYYY-MM` (UTC, already checked). Left out, the route answers 404 and the page
     * says this workbench cannot show usage.
     */
    usage?(month: string): UiUsage | Promise<UiUsage>;
    /** `refresh` looks again at what is slow to find, such as the agents. */
    status(options?: { refresh?: boolean }): UiStatus | Promise<UiStatus>;
    /** Called every poll while a page listens: keep it to a few `stat` calls. */
    revision(): UiRevision | Promise<UiRevision>;
    /**
     * Tests one saved connection, by the id of its card (`jira`, `mongo:staging`, `logs`), with one small read that
     * Jig judges like any other read. Left out, the workbench has no test button (the route answers 404). It never
     * rejects for what the connection does: a failure is `ok: false` with words a person can read. The server calls it
     * for one id at a time and only with an id of the shape the page makes.
     */
    testConnection?(id: string): UiConnectionTest | Promise<UiConnectionTest>;
    /**
     * What the form of one connection needs: the person's own values, the company's, what is locked, the environments.
     * Left out, the workbench cannot change connections: the routes below answer 404 and the page shows no controls.
     * `query` is a card id to change, or the kind of connection to add. Undefined when there is no form for it (404).
     */
    connectionForm?(query: UiConnectionFormQuery): UiConnectionForm | undefined | Promise<UiConnectionForm | undefined>;
    /**
     * Applies a draft to the text of the person's own `jig.json` and says what would change, without writing anything.
     * `draft` is what the page sent, unchecked: the source checks it. The answer holds a single-use `token` only when the
     * change is clean. A refusal is an answer with `problems`, never a throw.
     */
    previewConnection?(draft: unknown): UiConnectionPreview | Promise<UiConnectionPreview>;
    /**
     * Writes the change a preview offered, if the file is still what it was and the result is still clean. When it will not,
     * the answer says why, with the status the server sends. It never throws for that.
     */
    saveConnection?(token: string): UiSaveResult | Promise<UiSaveResult>;
    /**
     * Tests a draft that is not saved, like `testConnection` does a saved connection. The draft's section goes to the test
     * program by its standard input and is never written to a file. A failure is `ok: false` with plain words.
     */
    testConnectionDraft?(draft: unknown): UiConnectionTest | Promise<UiConnectionTest>;
    /**
     * Says a git rule as it is typed: its sentence, examples, what is wrong with it, and how a name tried against it fares.
     * It reads nothing and writes nothing. `request` is what the page sent, unchecked: the source checks it. Left out, the
     * form still works and shows no examples (the route answers 404).
     */
    explainGitRule?(request: unknown): UiRuleExplanation | Promise<UiRuleExplanation>;
    /**
     * The agents the Jig daemon started, and what the page may do about them (see `UiRunsController`). Left out, the runs
     * routes answer 404 and the page shows no Runs view.
     */
    runs?: UiRunsController;
    /**
     * Setting up or removing one detected agent from the Plugins page. Left out, the `/api/agents` routes answer 404 and
     * the page shows the command to copy instead.
     */
    agentSetup?: UiSetupController;
}

/** The connectors the page has forms for. `git` is the git section: its rules, protected branches and accounts. */
export type UiConnectionKind = "jira" | "mongo" | "logs" | "git";

/** What the page asks for to open a form: the card to change (`jira`, `mongo:staging`, `logs`), or a kind to add. */
export type UiConnectionFormQuery = { id: string } | { connector: UiConnectionKind };

/**
 * One connection as a form holds it. `values` has these keys, each as the person's `jig.json` writes it:
 * Jira `site`, `environment`, `auth`; Mongo `connection` (one connection, or several by cluster name) and `access`;
 * Logs `backend` and `environments`; Git `base`, `protected`, `ticketKeys`, `branchName`, `commitMessage`, `prTitle` and
 * `accounts` (the git section has no credential in it). A credential that holds a value (not a secret reference) is `{ "keep": true }`: the
 * page never receives it, and sends `{ "keep": true }` back to leave it as it is.
 */
export interface UiConnectionForm {
    connector: UiConnectionKind;
    /** The card, for one that exists. */
    id?: string;
    /** Mongo: the environment of the connection. */
    environment?: string;
    /** Whether a connection like this exists at all (your file or a company's). */
    exists: boolean;
    /** Whether your own `jig.json` defines it: only then can it be removed. */
    own: boolean;
    /** The person's own values. */
    values: Record<string, unknown>;
    /** What the extended files give, in the same shape: shown as defaults, and as what applies where there is no value. */
    defaults: Record<string, unknown>;
    /** The paths in `values` that a company file locks, dotted (`auth`, `backend.auth`). An empty text locks the whole form. */
    locked: string[];
    /** The environments that are defined, so that the form can pick one and say what it allows. */
    environments: UiEnvironment[];
    /** The secret backends that are on, so that the form can say what a reference may start with. */
    secretBackends: string[];
}

/** What the page sends to preview, test or save: the values of one card's form. */
export interface UiConnectionDraft {
    /** The card that is changed or removed. Left out to add. */
    id?: string;
    connector: UiConnectionKind;
    action: "add" | "edit" | "remove";
    /** Mongo: the Jig environment of the connection. */
    environment?: string;
    /** Environments this change defines, each with its kind. */
    newEnvironments?: { name: string; kind: "test" | "production" }[];
    values: Record<string, unknown>;
}

/** What a change would do. `problems` stop a save; `warnings` do not. */
export interface UiConnectionPreview {
    /** The unified diff of the person's own `jig.json`, with every credential that is not a reference hidden. */
    diff: string;
    warnings: string[];
    problems: string[];
    /** Single use, short lived, and only for this change to this file as it is now. Present when there is no problem. */
    token?: string;
    /** The file that would be written. */
    file: string;
}

export interface UiConnectionSaved {
    /** What to tell the person. */
    message: string;
    file: string;
    /** Where the file as it was is kept. Left out when there was no file. */
    history?: string;
}

/** What a save came to: it was done, or it was refused with a status for the answer and words a person can read. */
export type UiSaveResult =
    | ({ ok: true } & UiConnectionSaved)
    | { ok: false; status: 400 | 403 | 409 | 410 | 500; message: string };

/** What a test of one connection found. `summary` and `detail` are already cleaned (no secret, short). */
export interface UiConnectionTest {
    ok: boolean;
    summary: string;
    detail?: string;
    /** The Jig environment the test was judged in, when it got that far. */
    environment?: string;
    /** How long the test took, in milliseconds. */
    ms?: number;
    /** When the test ended, as an ISO time. */
    at: string;
}

/**
 * What `GET /api/approvals` answers: the questions that wait for the person here, oldest first (each as the gateway
 * wrote it, checked), and how many registered passkeys say they were confirmed. The count is a light read, not a check:
 * it only tells the page whether questions can come here at all.
 */
export interface UiApprovals {
    questions: WorkbenchQuestion[];
    passkeys: number;
}

/** What the page sends to `POST /api/approvals/answer`. A yes carries the passkey assertion; a no carries none. */
export interface UiApprovalAnswer {
    id: string;
    choice: WorkbenchChoice;
    assertion?: WorkbenchAssertion;
}

/** Opens the address in the person's browser; true when the browser took it. */
export type UiOpener = (url: string) => Promise<boolean>;

export interface UiOptions {
    source: UiSource;
    /** Open the boot address in the browser. Default: false. */
    open?: boolean;
    /** Default: the platform's own opener (`openBrowserUrl`). */
    opener?: UiOpener;
    /** How often a listening page's sections are checked for changes, in milliseconds. Default 1500. */
    pollMs?: number;
    /** The folder of the built page. Default: `web/dist` beside the sources. */
    webRoot?: string;
    /**
     * The port on 127.0.0.1, a whole number from 0 to 65535. Default 0: one the system picks. A port that is taken makes
     * `startUi` reject (`EADDRINUSE`): it never falls back to another, since a page people expect at a fixed address
     * must not quietly move to where another program could be waiting.
     */
    port?: number;
    /**
     * Where the gateways' approval questions are. When given, this workbench says it is open (`approvals/workbench.json`),
     * lists the questions and takes the person's answers. Without it the approval routes answer 404.
     */
    approvals?: { stateDir: string };
    /** For tests: the clock the boot token's expiry and a question's time are measured by. */
    now?: () => number;
}

export interface UiServer {
    /** The address to open: `http://localhost:<port>/#t=<token>`. The token works once, for five minutes. */
    readonly url: string;
    /** `http://localhost:<port>`. */
    readonly origin: string;
    readonly port: number;
    /** Whether the browser took the address, when `open` was asked; false otherwise. */
    readonly opened: Promise<boolean>;
    /** Makes a new one-time boot address, for a second browser. */
    bootUrl(): string;
    /** Pages listening to `/api/events` now. */
    listeners(): number;
    /** Whether the revision poll runs: only while a page listens. */
    polling(): boolean;
    /** Stops listening, ends every stream and forgets every token. */
    close(): Promise<void>;
}
