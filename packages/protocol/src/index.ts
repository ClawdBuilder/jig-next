// @clawdbuilder/jig-protocol: the types and contracts that Jig's packages, connectors and agent adapters share. Every public
// name is listed here; there is no `export *`, so adding to the surface is a line in this file.
export type {
    AgentAdapter,
    AgentDoctorContext,
    AgentInstallation,
    AgentSetupContext,
    DoctorLine,
    SetupChange,
    SetupManifest,
    SkillOverlay,
    SkillSource,
} from "./adapter.ts";
export type { AgentLauncher, LaunchCommand, LaunchSpec, RunEvent } from "./launcher.ts";
export type { JigApi, NestedCall, NestedCallResult, ProfileRegistration, ProfileSelection } from "./api.ts";
export type {
    HttpAuth,
    HttpErrorInfo,
    HttpMethod,
    HttpOAuth,
    HttpRequest,
    HttpResponse,
    HttpValue,
    OpenedTunnel,
    OutputKeep,
    ProgramCredential,
    RunOptions,
    RunResult,
    SignInRequest,
    SignInService,
    Transport,
    TransportRefusalInfo,
    TransportRequest,
    TransportResponse,
    Tunnel,
    TunnelKind,
    TunnelProvider,
} from "./network.ts";
export { DETECTS } from "./onboarding.ts";
export type {
    DetectName,
    OnboardingEntry,
    OnboardingItem,
    OnboardingMethod,
    OnboardingMethodChoice,
    OnboardingMethodField,
    OnboardingObjectField,
    OnboardingObjectForm,
    OnboardingSetup,
    OnboardingStore,
    ProposalItem,
} from "./onboarding.ts";
export type { Operation, OperationKind } from "./operation.ts";
export { JIG_EVENTS } from "./policy.ts";
export type {
    ApprovalKind,
    CallClass,
    CallOriginName,
    ClassifyRule,
    Decision,
    DecisionEvent,
    DecisionSource,
    Effect,
    EnvironmentConfig,
    EnvironmentInfo,
    EnvironmentKind,
    EnvironmentName,
    Facts,
    Gate,
    GateCall,
    GateVerdict,
    Preview,
    ProtectedPathInfo,
    ReviewApprovedEvent,
    Rule,
    StageDoneEvent,
    ToolDeclaration,
    WorkflowMove,
    WorkflowOnStartResult,
    WorkflowOnStartRun,
    WorkflowPullRequestReading,
    WorkflowReviewResult,
    WorkflowScenarioResult,
    WorkflowStateFile,
    WorkflowTestResult,
    WorkflowTicketStatus,
} from "./policy.ts";
export type {
    Answer,
    CallInput,
    CallRecord,
    CostFrom,
    DecisionRecord,
    EnforcedBy,
    ErrorKind,
    Outcome,
    RecordLine,
    SettingsAction,
    SettingsInput,
    SettingsProof,
    SettingsRecord,
    TurnInput,
    TurnRecord,
    Who,
} from "./records.ts";
export { canonicalTicketKey, isRunId, isTicketKey, ticketLockId } from "./runs.ts";
export type { ActorRef, RunProcess, RunRecord, RunStatus, RunUsage, RunWake, TicketRef } from "./runs.ts";
export type { UsageBy, UsageReport, UsageRow, UsageSession, UsageTotals } from "./usage.ts";
export type { SandboxNetworkMode, SandboxProvider, SandboxRunOptions, SandboxRunResult } from "./sandbox.ts";
export { isRefusal } from "./tool.ts";
export type {
    CallContext,
    ConnectorModule,
    ConnectorProbe,
    ConnectorProbeResult,
    ConnectorProbeTarget,
    ConnectorSectionSpec,
    EngineTool,
    JsonSchema,
    ToolResult,
} from "./tool.ts";
export { isWatchId, WATCH_LIMITS } from "./watch.ts";
export type {
    PollOutcome,
    StartWatch,
    WatchBackend,
    WatchDoneEvent,
    WatchEvent,
    WatchFilter,
    WatchInfo,
    WatchKind,
    WatchLabels,
    WatchPauseCode,
    WatchRecord,
    WatchResult,
    WatchStartRequest,
    WatchStatus,
    WatchUpdate,
    WatchWake,
    WatchWakeStatus,
} from "./watch.ts";
export { WORKBENCH_APPROVALS } from "./workbench.ts";
export type {
    WorkbenchAnswer,
    WorkbenchAssertion,
    WorkbenchChoice,
    WorkbenchPresence,
    WorkbenchQuestion,
} from "./workbench.ts";
export type {
    WatchChecked,
    WatchCheckReply,
    WatchCheckRequest,
    WatchFailure,
    WatchFailureCode,
    WatchPolled,
    WatchPollReply,
    WatchPollRequest,
} from "./watch-poll.ts";
export { MAX_WATCH_LINE_BYTES, WATCH_PROTOCOL } from "./watch-child.ts";
export type { WatchChildErrorCode, WatchChildHello, WatchChildReply, WatchChildRequest } from "./watch-child.ts";
