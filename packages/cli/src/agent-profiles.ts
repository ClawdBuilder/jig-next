// Per-agent profile folders in the CLI: the separate Jig profile, the agent's usual folder, the saved
// `agents.<agent>.configDir`, folder rules, and the commands a person copies after setting a separate profile up.
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { configuredAgentConfigDir, lockOf } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiAgentProfileInfo, UiSetupNextSteps } from "@clawdbuilder/jig-ui";
import type { RegisteredAdapter } from "./adapters.ts";
import type { CliContext } from "./context.ts";
import { shellWord } from "./shell-word.ts";

export interface AgentProfileMeta {
    agent: "claude-code" | "pi" | "opencode";
    envVar: string;
    binary: string;
    /** A new profile folder Jig sets up beside the person's usual one. */
    separateDir: string;
    /** The folder the agent uses today, from its environment or its default. */
    usualDir: string;
}

const MAX_DIR_CHARS = 4096;
const CONTROL = /[\x00-\x1f\x7f]/;
const PLACEHOLDER = /^\$\{[^}]*\}$/;

const trimOr = (value: string | undefined): string | undefined => {
    const text = value?.trim();
    return text === undefined || text === "" || PLACEHOLDER.test(text) ? undefined : text;
};

const expandTilde = (text: string, home: string): string =>
    text === "~" || text.startsWith("~/") ? path.join(home, text.slice(2)) : text;

const xdgConfigBase = (env: NodeJS.ProcessEnv, home: string): string => {
    const xdg = env.XDG_CONFIG_HOME;
    return xdg !== undefined && path.isAbsolute(xdg) ? xdg : path.join(home, ".config");
};

const namedDir = (value: string | undefined, home: string): string | undefined => {
    const text = trimOr(value);
    return text === undefined ? undefined : path.resolve(expandTilde(text, home));
};

const claudeUsualDir = (env: NodeJS.ProcessEnv, home: string): string =>
    namedDir(env.CLAUDE_CONFIG_DIR, home) ?? path.join(home, ".claude");

const piUsualDir = (env: NodeJS.ProcessEnv, home: string): string =>
    namedDir(env.PI_CODING_AGENT_DIR, home) ?? path.join(home, ".pi", "agent");

const opencodeUsualDir = (env: NodeJS.ProcessEnv, home: string): string =>
    namedDir(env.OPENCODE_CONFIG_DIR, home) ?? path.join(xdgConfigBase(env, home), "opencode");

export function agentProfileMeta(env: NodeJS.ProcessEnv, home: string, agent: string): AgentProfileMeta | undefined {
    if (agent === "claude-code") {
        const usualDir = claudeUsualDir(env, home);
        return {
            agent,
            envVar: "CLAUDE_CONFIG_DIR",
            binary: "claude",
            separateDir: path.resolve(home, ".claude-jig"),
            usualDir,
        };
    }
    if (agent === "pi") {
        const usualDir = piUsualDir(env, home);
        return {
            agent,
            envVar: "PI_CODING_AGENT_DIR",
            binary: "pi",
            separateDir: path.resolve(home, ".pi", "jig-next-agent"),
            usualDir,
        };
    }
    if (agent === "opencode") {
        const usualDir = opencodeUsualDir(env, home);
        return {
            agent,
            envVar: "OPENCODE_CONFIG_DIR",
            binary: "opencode",
            separateDir: path.resolve(xdgConfigBase(env, home), "opencode-jig"),
            usualDir,
        };
    }
    return undefined;
}

/** A path with `~` when it is under home, else as the resolved absolute path. */
export function tildeOrPath(dir: string, home: string): string {
    const full = path.resolve(dir);
    const base = path.resolve(home);
    const relative = path.relative(base, full);
    if (relative === "") return "~";
    if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        return `~/${relative.split(path.sep).join("/")}`;
    }
    return full;
}

/** The portable text written to `agents.<agent>.configDir` in jig.json. */
export const configDirForJig = (dir: string, home: string): string => tildeOrPath(dir, home);

/** The profile information the page shows: where the separate and usual folders are, what is saved, and any lock. */
export function resolveAgentProfileInfo(
    ctx: Pick<CliContext, "env" | "home">,
    jig: Pick<LoadedPolicyConfig, "sectionDefaults" | "sections" | "locks">,
    agent: string,
): UiAgentProfileInfo | undefined {
    const meta = agentProfileMeta(ctx.env, ctx.home, agent);
    if (meta === undefined) return undefined;
    const savedDir = configuredAgentConfigDir(jig, agent, ctx.home);
    const locked = lockOf(jig.locks, ["agents", agent, "configDir"]) !== undefined;
    const saved =
        savedDir === undefined
            ? undefined
            : savedDir === meta.separateDir
              ? ("separate" as const)
              : savedDir === meta.usualDir
                ? ("usual" as const)
                : ("custom" as const);
    return {
        ...(saved === undefined ? {} : { saved }),
        ...(savedDir === undefined ? {} : { savedDir }),
        ...(locked ? { locked: true } : {}),
        separateDir: meta.separateDir,
        usualDir: meta.usualDir,
        envVar: meta.envVar,
    };
}

const inside = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return (
        relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
};

const realOf = (file: string): string | undefined => {
    try {
        return realpathSync(file);
    } catch {
        return undefined;
    }
};

/** The real path a candidate would have, following the nearest existing ancestor. */
function realCandidate(candidate: string): string {
    const missing: string[] = [];
    let here = candidate;
    for (;;) {
        const real = realOf(here);
        if (real !== undefined) return path.join(real, ...missing.reverse());
        const parent = path.dirname(here);
        if (parent === here) return candidate;
        missing.push(path.basename(here));
        here = parent;
    }
}

export interface FolderCheck {
    home: string;
    configDir: string;
    stateDir: string;
}

export type FolderResult = { dir: string } | { problem: string };

/** Checks a profile folder: absolute or `~/`, not inside Jig's config or state folder, and not a link or another user's. */
export function checkProfileDir(raw: string, where: FolderCheck): FolderResult {
    if (typeof raw !== "string" || raw.trim() === "" || raw.length > MAX_DIR_CHARS || CONTROL.test(raw)) {
        return { problem: "Give the profile folder as an absolute path or one starting with ~/." };
    }
    const text = raw.trim();
    const expanded = expandTilde(text, where.home);
    if (!path.isAbsolute(expanded)) {
        return { problem: "The profile folder must be an absolute path or start with ~/." };
    }
    const candidate = path.resolve(expanded);
    const config = path.resolve(where.configDir);
    const state = path.resolve(where.stateDir);
    const realConfig = realOf(config) ?? config;
    const realState = realOf(state) ?? state;
    const real = realCandidate(candidate);
    if (inside(config, candidate) || inside(realConfig, real) || inside(state, candidate) || inside(realState, real)) {
        return { problem: "The profile folder cannot be inside Jig's config or state folder." };
    }
    let stat: ReturnType<typeof lstatSync> | undefined;
    try {
        stat = lstatSync(candidate);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            return { problem: "The profile folder cannot be looked at." };
        }
    }
    if (stat !== undefined) {
        if (stat.isSymbolicLink()) return { problem: "The profile folder is a link, not a plain folder." };
        if (!stat.isDirectory()) return { problem: "The profile folder is not a folder." };
        if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
            return { problem: "The profile folder belongs to another user." };
        }
        const realExisting = realOf(candidate);
        if (realExisting !== undefined && (inside(realConfig, realExisting) || inside(realState, realExisting))) {
            return { problem: "The profile folder cannot be inside Jig's config or state folder." };
        }
    }
    return { dir: candidate };
}

/** Creates a new separate profile folder private (0700); an existing folder is left as it is. */
export function ensureProfileDir(dir: string): boolean {
    if (existsSync(dir)) return false;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return true;
}

/** Where a CLI setup targets: `--profile`, else `agents.<agent>.configDir`, else the agent's usual folder. */
export function resolveSetupTarget(
    ctx: Pick<CliContext, "env" | "home" | "cwd" | "configDir" | "stateDir">,
    jig: LoadedPolicyConfig,
    agent: string,
    profileFlag: string | undefined,
): FolderResult & { from?: string } {
    const meta = agentProfileMeta(ctx.env, ctx.home, agent);
    if (meta === undefined) return { problem: `agent "${agent}" has no profile folder` };
    if (profileFlag !== undefined) {
        const checked = checkProfileDir(profileFlag, ctx);
        return "problem" in checked ? checked : { dir: checked.dir, from: "--profile" };
    }
    const saved = configuredAgentConfigDir(jig, agent, ctx.home);
    if (saved !== undefined) {
        const checked = checkProfileDir(saved, ctx);
        if ("problem" in checked) return checked;
        return { dir: checked.dir, from: `agents.${agent}.configDir in jig.json` };
    }
    return { dir: meta.usualDir, from: "the default" };
}

const signInOf = (
    agent: string,
    meta: AgentProfileMeta,
    envAssign: string,
    separate: boolean,
): Pick<UiSetupNextSteps, "signInCommand" | "signInThen" | "launchCommand"> => {
    if (!separate) return {};
    if (agent === "claude-code") {
        const command = `${envAssign} ${meta.binary}`;
        return {
            signInCommand: command,
            signInThen: "Then run /login inside Claude Code.",
            launchCommand: command,
        };
    }
    if (agent === "pi") {
        const command = `${envAssign} ${meta.binary}`;
        return { signInCommand: command, signInThen: "Then run /login inside Pi.", launchCommand: command };
    }
    if (agent === "opencode") {
        return {
            signInCommand: `${envAssign} ${meta.binary} auth login`,
            launchCommand: `${envAssign} ${meta.binary}`,
        };
    }
    return {};
};

/** What the person still does after setup, with the separate profile's sign-in and hand-launch commands. */
export function nextStepsForAgent(
    registered: RegisteredAdapter | undefined,
    agent: string,
    profile: "separate" | "usual",
    profileDir: string,
    home: string,
): UiSetupNextSteps | undefined {
    const meta = agentProfileMeta({}, home, agent);
    if (meta === undefined) return undefined;
    const separate = profile === "separate" && path.resolve(profileDir) !== meta.usualDir;
    const shown = tildeOrPath(profileDir, home);
    const envAssign = `${meta.envVar}=${shellWord(shown)}`;
    const base = registered?.nextSteps?.();
    const commands = (base?.commands ?? []).map((command) =>
        separate && command.startsWith(`${meta.binary} `) ? `${envAssign} ${command}` : command,
    );
    const notes = [...(base?.alternatives ?? [])];
    if (separate) {
        if (agent === "claude-code") {
            notes.push(
                `Sign in to Claude Code once inside ${shown}; Jig's plugin is installed there and your usual profile stays untouched.`,
            );
        } else if (agent === "pi") {
            notes.push(`Sign in to Pi once inside ${shown}; auth.json there stays separate from your usual profile.`);
        } else if (agent === "opencode") {
            notes.push(`Your usual OpenCode config and plugins stay untouched; this profile has its own settings.`);
        }
    }
    const signIn = signInOf(agent, meta, envAssign, separate);
    const about = base?.about ?? (separate ? `What to do once in the separate profile ${shown}:` : undefined);
    if (about === undefined && commands.length === 0 && !separate) return undefined;
    return {
        ...(about === undefined ? {} : { about }),
        ...(commands.length === 0 ? {} : { commands }),
        ...signIn,
        ...(notes.length === 0 ? {} : { notes }),
    };
}
