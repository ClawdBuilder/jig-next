// Shared types for @clawdbuilder/jig-sandbox. No runtime dependencies, no network imports.
import type { LoadedPolicyConfig, ProtectedPath, SandboxNetworkSetting } from "@clawdbuilder/jig-policy";
import type { SandboxProvider, SandboxRunOptions, SandboxRunResult } from "@clawdbuilder/jig-protocol";

export type SandboxBackend = "bwrap" | "seatbelt" | "none";

/** Result of checking whether the host OS sandbox actually works right now. */
export interface SandboxProbe {
    readonly ok: boolean;
    readonly backend: SandboxBackend;
    readonly version?: string;
    readonly program?: string;
    /** True on Linux bwrap >= 0.8 where `--disable-userns` is supported. */
    readonly supportsDisableUserns?: boolean;
    /** True when running on WSL2. */
    readonly wsl?: boolean;
    /** True on WSL2 only after the probe confirmed `.exe` interop fails inside the sandbox. */
    readonly wslInteropBlocked?: boolean;
    /** Human-readable reason why the sandbox is unavailable. */
    readonly reason?: string;
    /** Concrete step to fix the problem (never recommending weakening host security first). */
    readonly fix?: string;
}

/** What a command's sandbox filesystem and environment rules come from. */
export interface SandboxRulesInput {
    /** Fixed session folder (never per-call model workdir). */
    sessionRoot: string;
    /** Working folder of this specific command (may be outside sessionRoot → runs read-only there). */
    cwd: string;
    home: string;
    env: NodeJS.ProcessEnv;
    config: LoadedPolicyConfig;
    configDir: string;
    stateDir: string;
    /** Session-private persistent temp folder (bound at /tmp on Linux, TMPDIR on macOS). */
    sessionTmp: string;
    /** Extra writable roots for this run (e.g. workflow bound repos), validated against the same floor. */
    extraWritableRoots?: readonly string[];
    /** Agent-specific protected paths (e.g. piProtectedPaths, opencodeProtectedPaths). */
    extraProtectedPaths?: readonly ProtectedPath[];
    /** Paths owned by the agent that cannot sit inside a writable root (config/data/state dirs). */
    forbiddenRootContains?: readonly string[];
    /** True for a role whose JIG_ROLE_POLICY forbids writes (`writes: false`). */
    roleReadOnly?: boolean;
    /** Platform override for unit tests. Default: `process.platform`. */
    platform?: NodeJS.Platform;
    /** Override WSL detection for tests. */
    wsl?: boolean;
    /** Extra read-only host paths needed if they live under `/tmp` (e.g. nodePath, Jig dist). */
    neededReadPaths?: readonly string[];
}

/** Computed filesystem policy for one command invocation. */
export interface SandboxRules {
    readonly platform: NodeJS.Platform;
    readonly wsl: boolean;
    /** Validated writable roots (empty when roleReadOnly is true). Sorted shallowest-first. */
    readonly writableRoots: readonly string[];
    /** Session-private temp folder. */
    readonly sessionTmp: string;
    /** Every existing directory between a writable root and an existing guarded path (stops rename-the-parent). */
    readonly ancestorBinds: readonly string[];
    /** Existing guarded paths inside writable roots, mounted read-only. */
    readonly existingGuarded: readonly string[];
    /** Guarded paths inside writable roots that do NOT exist yet (never mounted; audited after exit). */
    readonly absentGuarded: readonly string[];
    /** Symlinks found at guarded paths inside writable roots (quarantined rather than mounted). */
    readonly symlinkGuarded: readonly string[];
    /** Existing secret directories (mounted as empty read-only tmpfs). */
    readonly secretDirs: readonly string[];
    /** Existing secret files (bound over `/dev/null` with MS_NODEV on Linux). */
    readonly secretFiles: readonly string[];
    /** All logical secret paths (for `canWrite` and macOS Seatbelt). */
    readonly allSecrets: readonly string[];
    /** All logical guarded paths inside writable roots (for `canWrite` and macOS Seatbelt). */
    readonly allGuarded: readonly string[];
    /** Known `.git` dirs/files and bare repositories before the command (for nested-repo detection in audit). */
    readonly knownGitEntries: readonly string[];
    /** Known common git directories, used to validate legitimate worktree pointers. */
    readonly knownCommonDirs: readonly string[];
    /** Known worktree metadata gitdirs (`<commonDir>/worktrees/*`) before the command. */
    readonly knownWorktreeGitDirs: readonly string[];
    /** Host paths under `/tmp` that must be re-bound read-only after `--bind <sessionTmp> /tmp`. */
    readonly rebindReadOnlyUnderTmp: readonly string[];
    /** Floor violations that prevented the session root from being safely sandboxed. */
    readonly rootProblems: readonly string[];
    /** Non-fatal warnings (e.g. an ignored `allowWrite` entry that hit a floor). */
    readonly warnings: readonly string[];
}

export interface ScrubbedEnv {
    readonly env: Record<string, string>;
    readonly unsetNames: readonly string[];
    /** Scrubbed credential values (>= 8 chars) to register with the session redactor. */
    readonly redactedValues: readonly string[];
}

export interface AuditEntry {
    readonly originalPath: string;
    readonly quarantinedTo?: string;
    readonly reason: string;
}

export interface SandboxAuditReport {
    readonly removed: readonly AuditEntry[];
}

export interface StreamRunOptions extends SandboxRunOptions {
    /** Called with cleaned chunks as the command prints output. */
    onData?: (chunk: string) => void;
    /** Inner shell path (e.g. `/bin/bash`). */
    shell?: string;
    /** Extra env vars to pass into the sandboxed command (e.g. `PI_*` session vars). */
    extraEnv?: Readonly<Record<string, string>>;
}

export interface StreamRunResult extends SandboxRunResult {
    /** Full redacted, ANSI-stripped output (uncapped) for optional spill-file writing by callers. */
    readonly fullOutput: string;
    readonly wallTimeSeconds: number;
    readonly audit: SandboxAuditReport;
    readonly hint?: string;
}

export const SHIM_SPEC_ENV = "JIG_SANDBOX_SPEC";

/** Where the host MCP socket is mounted inside the sandbox and named in macOS Seatbelt profiles. */
export const IN_SANDBOX_MCP_SOCK = "/tmp/.jig-mcp.sock";

/** Where the host LLM auth proxy socket is mounted inside the sandbox on Linux. */
export const IN_SANDBOX_LLM_SOCK = "/tmp/.jig-llm.sock";

/** Where the host hook broker socket is mounted inside the sandbox on Linux. */
export const IN_SANDBOX_HOOK_SOCK = "/tmp/.jig-hook.sock";

/** Specification handed from OpenCode's `shell.create.before` hook to `jig-sandbox-shim.mjs`. */
export interface SandboxShimSpec {
    readonly sessionRoot: string;
    readonly configDir?: string;
    readonly stateDir?: string;
    readonly sessionTmp: string;
    readonly innerShell?: string;
    readonly proxySocket?: string;
    readonly proxyPort?: number;
    readonly nodePath?: string;
    readonly roleReadOnly?: boolean;
    readonly extraProtectedPaths?: readonly ProtectedPath[];
    readonly forbiddenRootContains?: readonly string[];
}

/** A session-scoped OS sandbox implementing `SandboxProvider` plus streaming and lifecycle control. */
export interface ManagedSandbox extends SandboxProvider {
    readonly backend: SandboxBackend;
    readonly effectiveMode: SandboxNetworkSetting;
    readonly sessionTmp: string;
    readonly proxySocket?: string;
    readonly proxyPort?: number;
    whenReady(): Promise<void>;
    probe(): Promise<SandboxProbe>;
    /** Runs a shell command inside the sandbox with optional streaming callbacks and full redacted output. */
    exec(command: string, options: StreamRunOptions): Promise<StreamRunResult>;
    /** Stateless sweep of workspace guards (safe to call at session start, before commands, and after exit). */
    sweep(): SandboxAuditReport;
    /** Stops any proxy, kills active sandboxed children, and cleans up the session tmp directory. */
    stop(): Promise<void>;
}
