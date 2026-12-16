// The public shapes of a runtime: what it is made with, what it asks, and what a call gives back.
import type { Classification, LoadedPolicyConfig, Redactor, ResolvedConfigFile } from "@clawdbuilder/jig-policy";
import type {
    ApprovalKind,
    CallOriginName,
    ConnectorModule,
    ConnectorProbeTarget,
    Decision,
    EnforcedBy,
    EngineTool,
    ErrorKind,
    Facts,
    JigApi,
    Outcome,
    Preview,
    SandboxProvider,
    WatchBackend,
    WatchCheckReply,
    WatchCheckRequest,
    WatchLabels,
    WatchPollReply,
    WatchPollRequest,
} from "@clawdbuilder/jig-protocol";
import type { Masker } from "./mask/index.ts";
import type { ApprovalDecision, PreviewAnswer, PreviewServer } from "./preview-server.ts";

/** One question for the person, about one call. Everything in it is a copy: changing it changes nothing that runs. */
export interface ApprovalRequest {
    callId: string;
    tool: string;
    /** The line that names the tool, the action, the environment and the effect. */
    header: string;
    classification: Classification;
    preview: Preview;
    input: Record<string, unknown>;
    /** The screen the rules or the tool chose. */
    kind: ApprovalKind;
    /** Whether "Allow for this session" would be remembered. */
    allowSession: boolean;
    /** Who made the call: the agent, or a workflow that runs it when a ticket enters a stage. */
    origin: CallOriginName;
}

/** The folders a runtime keeps its state in and reads `jig.json` from. */
export interface RuntimeFolders {
    stateDir: string;
    configDir: string;
}

/** Makes the watch backend of one runtime. */
export type WatchBackendFor = (folders: RuntimeFolders) => WatchBackend;

export interface RuntimeOptions {
    /** The folder of `jig.json`. Default: as `resolveConfigFile` finds it. */
    configDir?: string;
    fallbackConfigDirs?: readonly string[];
    /** Records, spill files and the daily mask key go here. Default: `$JIG_STATE_DIR`, else the XDG state folder. */
    stateDir?: string;
    /** Default: this process's environment. */
    env?: NodeJS.ProcessEnv;
    /** The agent's working folder. */
    cwd: string;
    home?: string;
    connectors?: readonly ConnectorModule[];
    agentName?: string;
    /** Default: a new id. */
    sessionId?: string;
    now?: () => Date;
    /** False says no person can be asked, whatever `askApproval` is. Without `askApproval` nobody can be asked. */
    hasUI?: boolean;
    /** The sandbox around the agent's shell, when there is one. */
    sandbox?: SandboxProvider;
    /** Where the watches connectors start are kept and polled, or what makes it for this runtime's folders: the backend must
     *  judge by the same `jig.json`. Without it, `jig.watches.start` rejects. */
    watches?: WatchBackend | WatchBackendFor;
    /** How long `stop()` waits for the connectors to close. Default: `CLOSE_GRACE_MS` (5 seconds). */
    closeGraceMs?: number;
    /** How long `watchPoll()` waits for one poll. Default: `WATCH_POLL_TIMEOUT_MS` (60 seconds). */
    watchPollTimeoutMs?: number;
    /** How long `probe()` waits for a connection test. Default: `PROBE_TIMEOUT_MS` (20 seconds). */
    probeTimeoutMs?: number;
    /**
     * Connector sections to read as if the person's own file held them, by name. Nothing is written: the file stays as it
     * is, and this runtime only reads these sections differently. It is how the workbench tests a draft before it is
     * saved. The company's defaults and locks still apply, so a draft that breaks a lock is a configuration problem. A
     * name that is one of Jig's own keys (`rules`, `secrets`, ...) is refused.
     */
    sectionOverrides?: Readonly<Record<string, Record<string, unknown>>>;
    /** Asks the person. Anything but `allow` or `allow-session` refuses the call. A preview page's `waitForAnswer` fits. */
    askApproval?(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision | PreviewAnswer>;
}

export interface ExecuteRequest {
    callId: string;
    tool: string;
    input: Record<string, unknown>;
    /** The working folder of this call. Default: the runtime's. */
    cwd?: string;
    signal?: AbortSignal;
    progress?: (text: string) => void;
    enforcedBy?: EnforcedBy;
    agent?: string;
    /** Whether a person can be asked about this call. Default: whether the runtime has `askApproval`. When false, a
     *  call that would ask is refused (`no-screen`). */
    hasUI?: boolean;
    /** What a person already answered about this call, for a host that cannot hold the call open while it asks. A yes
     *  runs the call only while it still raises the same question; anything else never runs it. */
    answered?: ApprovalAnswer;
    /** A host's own reason not to run this call. It is judged and recorded like any other, and never runs. `line` is
     *  what the record keeps, when the reason may quote the call's input. */
    refusal?: { errorKind: ErrorKind; reason: string; line?: string };
}

/** The answer to a question that `assess` gave. Only the host that showed the question may make one. */
export interface ApprovalAnswer {
    /** The `question` of the assessment the person was shown. */
    question: string;
    /** The preview of that assessment. The tool gets it as `call.seen`. */
    preview: Preview;
    decision: ApprovalDecision | PreviewAnswer["decision"];
    /** The screen the person answered on, for the record. */
    kind: ApprovalKind;
    waitedMs: number;
}

/** What `assess` found: nothing has run and nothing is recorded. For `allow` and `deny`, `executeCall` does the call or
 *  refuses and records it. */
export type Assessment =
    | { decision: "allow" }
    | { decision: "deny" }
    /** The tool's preview found the input invalid, so there is nothing to ask about. */
    | { decision: "invalid"; message: string }
    | {
          decision: "ask";
          /** The question, as `askApproval` would get it. Everything in it is a copy. */
          request: ApprovalRequest;
          /** The tool's preview, without what `request.preview` adds for the person. */
          preview: Preview;
          /** A digest of what is asked about: the call, its folder, its classification and any gate's reason. */
          question: string;
      };

export interface ExecuteResult {
    /** What the model reads: redacted, masked where needed and capped. */
    text: string;
    /** The tool's structured data, cleaned the same way; left out when the result was cut. */
    data?: unknown;
    isError: boolean;
    decision: Decision;
    outcome: Outcome;
    errorKind?: ErrorKind;
    facts?: Facts;
}

/** What a connection test found, as the person is told: cleaned like any result and at most 500 characters each. */
export interface ConnectorProbeOutcome {
    ok: boolean;
    summary: string;
    detail?: string;
    /** The Jig environment the test was judged in. Left out when the test never got as far as naming one. */
    environment?: string;
    /** From the ask to the answer. */
    ms: number;
}

/** A kind of watch this runtime can check and poll. */
export interface WatchKindInfo {
    kind: string;
    plugin: string;
    /** The tool its polls are judged and recorded as. */
    tool: string;
    intervalMs: number;
}

export interface Runtime {
    readonly api: JigApi;
    readonly config: LoadedPolicyConfig;
    readonly configFile: ResolvedConfigFile;
    readonly stateDir: string;
    readonly sessionId: string;
    readonly tools: ReadonlyMap<string, EngineTool>;
    readonly redactor: Redactor;
    readonly masker: Masker;
    /** Preview pages for the host's `askApproval`. Nothing listens until a page is opened. */
    readonly previews: PreviewServer;
    registerConnector(connector: ConnectorModule): void;
    /** Judges one call and, when it would ask, builds the question. Never rejects. */
    assess(request: ExecuteRequest): Promise<Assessment>;
    /** Judges, asks about, runs, cleans and records one call. Never rejects for what a tool or a rule does. */
    executeCall(request: ExecuteRequest): Promise<ExecuteResult>;
    /**
     * Tests one saved connection for a person (the workbench's "Test connection"). It is judged as a read call in the
     * connection's environment with the origin "person" and no screen, run with a time limit, cleaned, and recorded as
     * one line. Never rejects: a connector with no test, a name that is not configured, a refusal and a failure each
     * come back as `ok: false` with words a person can read.
     */
    probe(connector: string, target: ConnectorProbeTarget): Promise<ConnectorProbeOutcome>;
    /** Where this runtime's watches are, as its host gave it. */
    readonly watches: WatchBackend | undefined;
    /** Who a watch started now would belong to: this session, the ticket it works on and its run. */
    watchOwner(): WatchLabels;
    /** The kinds of watch the connectors registered that can be run. */
    watchKinds(): readonly WatchKindInfo[];
    /** One line for each kind that was registered and cannot be run, for the host's status. */
    watchProblems(): readonly string[];
    /**
     * Checks a watch before it is kept: its kind, its spec, the environment it reads in, and whether Jig's rules allow that
     * read without asking. Nothing is polled. Never rejects.
     */
    watchValidate(request: WatchCheckRequest): Promise<WatchCheckReply>;
    /**
     * Checks the same again and polls once, with a time limit. What comes back was cleaned like any result; the kind's own
     * `state` was not, and is for the next poll only. Never rejects: `pause` says whether polling again can help.
     */
    watchPoll(request: WatchPollRequest, signal?: AbortSignal): Promise<WatchPollReply>;
    /** Closes the preview pages and every registered connector (`ConnectorModule.close`), waiting for them at most
     *  `closeGraceMs`. Only the first call does it; a later one gives the same promise. */
    stop(): Promise<void>;
}
