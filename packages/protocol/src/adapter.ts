// The adapter contract: what it takes to set Jig up in one coding agent, check that setup and take it out again.

/** An agent found on this machine. */
export interface AgentInstallation {
    readonly agent: string;
    readonly version?: string;
    readonly configDir?: string;
    readonly detail?: string;
}

/** One line of a doctor report. `fix` says what the person can do about it. */
export interface DoctorLine {
    readonly status: "ok" | "warn" | "error" | "info";
    readonly label: string;
    readonly detail?: string;
    readonly fix?: string;
}

export interface AgentDoctorContext {
    readonly env: NodeJS.ProcessEnv;
    readonly cwd: string;
    readonly configDir: string;
    readonly stateDir: string;
}

/** One change setup would make. */
export interface SetupChange {
    readonly kind: "write" | "merge" | "install" | "copy" | "remove";
    readonly target: string;
    readonly summary: string;
    readonly data?: unknown;
}

/** What setup applied, as `removeSetup` is given it to take it out again. */
export interface SetupManifest {
    readonly agent: string;
    readonly version: string;
    readonly appliedAt: string;
    readonly changes: readonly SetupChange[];
}

export interface AgentSetupContext extends AgentDoctorContext {
    readonly dryRun?: boolean;
    /** The profile folder this setup targets: `--profile`, else `agents.<agent>.configDir`, else the agent's usual one. */
    readonly profileDir?: string;
}

export interface SkillSource {
    readonly name: string;
    readonly path: string;
}

export interface SkillOverlay {
    readonly skill: string;
    readonly displayName: string;
    readonly path: string;
}

/** One agent's adapter. Setup is planned first and applied separately, so that a person can be shown the changes. */
export interface AgentAdapter {
    readonly name: string;
    detect(env: NodeJS.ProcessEnv): Promise<AgentInstallation | undefined>;
    doctor(ctx: AgentDoctorContext): Promise<DoctorLine[]>;
    planSetup(ctx: AgentSetupContext): Promise<SetupChange[]>;
    applySetup(changes: readonly SetupChange[]): Promise<void>;
    removeSetup(manifest: SetupManifest): Promise<void>;
    syncSkills(sources: readonly SkillSource[], overlays: readonly SkillOverlay[]): Promise<void>;
}
