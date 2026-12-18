// @clawdbuilder/jig-policy: Jig's policy engine. Pure and stateless, it knows no agent and reaches no network. Every public
// name is listed here; there is no `export *`, so adding to the surface is a line in this file.
export { canonicalAction, RENAMED_ACTIONS, renamedAction, renamedInRules } from "./action-names.ts";
export { configuredAgentConfigDir, parseAgentConfigDirValue } from "./agents-config.ts";
export {
    BUILT_IN_TOOLS,
    classify,
    classifyOperation,
    effectFromHints,
    InvalidInputError,
    matchesName,
    UNKNOWN_CLASS,
} from "./classify.ts";
export type { ClassifyDeps, Classification, ClassSource, ToolAnnotations, ToolInfo } from "./classify.ts";
export { floorViolation, SECRET_BACKENDS } from "./config-parse.ts";
export type { PassSettings, PathLists, SecretSettings } from "./config-parse.ts";
export {
    commandMatches,
    decide,
    isOutside,
    namesNothing,
    namesOutsideCommand,
    ruleMatches,
    sessionKey,
} from "./decide.ts";
export type { DecidedCall, DecideInput, Verdict } from "./decide.ts";
export { BUILT_IN_ENVIRONMENTS, buildEnvironments, describeProblem } from "./environments.ts";
export type { EnvironmentLayer, Environments, PolicyProblem } from "./environments.ts";
export { evaluateOperation } from "./evaluate.ts";
export type { PolicyEvalContext, PolicyEvaluation } from "./evaluate.ts";
export { loadPolicyConfig } from "./extends.ts";
export type { LoadedPolicyConfig, PolicyAddition, PolicyFileConfig } from "./extends.ts";
export { validateAccounts } from "./git-accounts.ts";
export { checkGitRules, gitRulesOf, gitSectionOf } from "./git-enforce.ts";
export type { GitRulesContext } from "./git-enforce.ts";
export {
    explainGitRule,
    GIT_RULE_KEYS,
    gitRuleProblems,
    gitSectionProblems,
    baseProblem,
    layerSection,
    protectedMatcher,
    protectedProblem,
    readGitRule,
    readGitRules,
    RULE_NAMES,
    ruleAllows,
    ruleBreach,
    ruleRefusal,
} from "./git-rules.ts";
export type { GitRule, GitRules, ReadRule, RuleExplanation, RuleKey, RuleName } from "./git-rules.ts";
export { isDangerousGitSetting, refusalFromList } from "./git-settings.ts";
export { readTicketKeys, ticketSentence } from "./git-templates.ts";
export { CHOICES, lockOf, lockProblems, REPLACED_WHOLE } from "./locks.ts";
export { flavour } from "./path-forms.ts";
export {
    appendPrivateLine,
    CONFIG_FILE_NAME,
    configDir,
    configFile,
    createPrivateFile,
    privateDir,
    privateDirIn,
    privateFolder,
    removeIfEmpty,
    removeOldFiles,
    replacePrivateFile,
    resolveConfigFile,
    stateDir,
} from "./paths.ts";
export type { ResolvedConfigFile } from "./paths.ts";
export { defaultProtectedPaths, earlyStateSecretFolders, stateFolderPaths } from "./protected-defaults.ts";
export type { DefaultProtectedInput } from "./protected-defaults.ts";
export {
    checkOperationPath,
    coversHome,
    expandProtected,
    guardedEntry,
    isListablePath,
    mergeProtected,
    secretEntry,
} from "./protected-paths.ts";
export type {
    PathContext,
    ProtectedCheckContext,
    ProtectedKind,
    ProtectedPath,
    ProtectedSource,
    Refusal,
} from "./protected-paths.ts";
export {
    callRecord,
    cleanFacts,
    cleanupRecords,
    conditionOf,
    conditionProblem,
    decisionRecord,
    formatDuration,
    oneLine,
    recordsDir,
    recordsFile,
    runIdOf,
    settingsRecord,
    summarize,
    ticketOf,
    turnRecord,
    writeRecord,
} from "./records.ts";
export type {
    Answer,
    CallInput,
    CallRecord,
    DecisionInput,
    DecisionRecord,
    EnforcedBy,
    ErrorKind,
    Outcome,
    RecordLine,
    SettingsInput,
    SettingsRecord,
    Summary,
    TurnInput,
    TurnRecord,
    Who,
} from "./records.ts";
export { createRedactor, mapStrings, REDACTED, RedactionError, secretForms } from "./redact.ts";
export {
    aggregateUsage,
    daysOfMonth,
    MONTH,
    monthOf,
    turnsToCount,
} from "./usage-report.ts";
export type { UsageOptions } from "./usage-report.ts";
export {
    costFor,
    costOf,
    DEFAULT_PRICES,
    normalizeModel,
    priceTable,
    priceTokens,
    readPriceOverrides,
    usagePricesOf,
} from "./usage-prices.ts";
export type {
    ModelPrice,
    PriceEntry,
    PriceOverride,
    PriceTable,
    TokenCounts,
    TurnCost,
    UsageProblem,
} from "./usage-prices.ts";
export type { Redactor } from "./redact.ts";
export { GATE_NAME, roleGate, roleVerdict } from "./role-gate.ts";
export {
    ACTION_NAME_PATTERN,
    checkRolePolicy,
    readRolePolicy,
    ROLE_POLICY_VARIABLE,
    TOOL_NAME_PATTERN,
    writeRolePolicy,
} from "./role-policy.ts";
export type { ActionMap, PolicyReading, RolePolicy } from "./role-policy.ts";
export { isRepositoryRunsLater, projectFoldersBelowHome, RUNS_LATER, runsLaterPaths } from "./runs-later.ts";
export type { RunsLaterPath } from "./runs-later.ts";
export {
    collectSecretReferences,
    defaultSandboxConfig,
    domainMatches,
    mergeSandbox,
    normalizeDomain,
    parseSandbox,
    programProblem,
    SANDBOX_LLM_AUTH_ORDER,
    SANDBOX_NETWORK_ORDER,
} from "./sandbox-config.ts";
export type {
    NamedSandboxLayer,
    SandboxLayer,
    SandboxLlmAuthSetting,
    SandboxNetworkSetting,
    SandboxPolicyConfig,
    SecretReferences,
} from "./sandbox-config.ts";
export { matchShipped } from "./shipped-match.ts";
export { isSecretEnvVar, SECRET_ENV_VARS } from "./secret-env.ts";
export { SHIPPED_RULES } from "./shipped-rules.ts";
export type { ShippedHit, ShippedRule } from "./shipped-rules.ts";
export {
    checkWorkflowHolds,
    headOf,
    readWorkflowHolds,
    stageModelLimits,
    stageModelProblem,
    WORKFLOW_HOLDS_FILE,
    workflowFolders,
    WORKFLOWS_FOLDER,
    workflowTicketsDir,
} from "./workflow-holds.ts";
export type {
    ActiveWorkflowHold,
    StageModels,
    WorkflowHoldsContext,
    WorkflowHoldsFile,
} from "./workflow-holds.ts";
