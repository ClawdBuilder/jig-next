// What the workbench shows and where it comes from. The server knows no file of Jig's: everything it serves comes
// through a `UiSource` it is given, so `jig ui` gives one built from the CLI's readers and a later `jig serve` can give a
// richer one. Every shape here is plain JSON, sent to the page as it is. The page (`web/`) imports these types.
import type {
    DoctorLine,
    RecordLine,
    WorkbenchAssertion,
    WorkbenchChoice,
    WorkbenchQuestion,
} from "@clawdbuilder/jig-protocol";

/** The parts of the page that a change can touch, each with its own fingerprint. */
export type UiSection = "tickets" | "trace" | "status" | "approvals";

/** The sections a `UiSource` fingerprints. The approvals are not one: the server reads those itself. */
export type UiSourceSection = Exclude<UiSection, "approvals">;

/** A cheap fingerprint of each section: when one changes, the page reloads that section. */
export type UiRevision = Readonly<Record<UiSourceSection, string>>;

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
    tests?: { passed: boolean; head: string; ranAt: string; summary: string };
    review?: { head: string; at: string };
    pullRequest?: {
        number?: number;
        state?: string;
        isDraft?: boolean;
        url?: string;
        checks?: { pass: number; fail: number; pending: number; total: number };
        error?: string;
    };
}

export interface UiScenario {
    id: string;
    status: "pass" | "fail" | "waived";
    at: string;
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

export type UiRecordKind = "call" | "decision" | "turn";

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
}

export type UiDoctorLine = DoctorLine & { agent?: string };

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
}

/**
 * Where everything the workbench shows comes from. Each method may answer at once or with a promise. The server calls
 * them only for a request that carried a valid session, and never with input it has not checked.
 */
export interface UiSource {
    overview(): UiOverview | Promise<UiOverview>;
    tickets(): UiTickets | Promise<UiTickets>;
    /** One file of a ticket's folder. Throws a `UiFileError` (`readConfinedTextFile`) when it cannot be shown. */
    ticketFile(key: string, name: string): UiTicketFile | Promise<UiTicketFile>;
    trace(query: UiTraceQuery): UiTrace | Promise<UiTrace>;
    /** `refresh` looks again at what is slow to find, such as the agents. */
    status(options?: { refresh?: boolean }): UiStatus | Promise<UiStatus>;
    /** Called every poll while a page listens: keep it to a few `stat` calls. */
    revision(): UiRevision | Promise<UiRevision>;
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
