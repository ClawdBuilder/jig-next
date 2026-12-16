// What only Codex needs protected in addition to the policy engine's defaults: its config, prompts, skills and rules are
// read-only, its login is secret unless an explicit llmAuth mode needs it, and pending approvals stay hidden. No hooks:
// every entry is guarded or secret, never ask.
import { isAbsolute, posix, win32 } from "node:path";
import { guardedEntry, projectFoldersBelowHome, secretEntry } from "@clawdbuilder/jig-policy";
import type { ProtectedPath } from "@clawdbuilder/jig-policy";

export type CodexLlmAuth = "proxy" | "scoped-credential" | "direct";

export interface CodexProtectedInput {
    /** Codex's home folder (`CODEX_HOME` or `~/.codex`), not the folder of `jig.json`. */
    readonly configDir: string;
    /** The session's working folder. */
    readonly cwd: string;
    readonly home: string;
    /** Jig's state folder; when given, pending approvals and previews are secret. */
    readonly stateDir?: string;
    /** How Codex's credentials reach the session. Default `proxy`, which hides `auth.json`. */
    readonly llmAuth?: CodexLlmAuth;
    /** Default: this process's platform. */
    readonly platform?: NodeJS.Platform;
}

const GUARDED = ["config.toml", "prompts", "skills", "rules", "agents.md", "AGENTS.md", "instructions.md"];
const PROJECT_GUARDED = [
    ".codex",
    ".codex/config.toml",
    ".codex/instructions.md",
    ".codex/agents.md",
    ".codex/AGENTS.md",
];

/** Codex's protected paths, to add to the policy engine's defaults. */
export function codexProtectedPaths(input: CodexProtectedInput): ProtectedPath[] {
    const { configDir, cwd, home, stateDir } = input;
    const platform = input.platform ?? process.platform;
    const paths = platform === "win32" ? win32 : posix;
    const guarded = (target: string, note: string): ProtectedPath => ({
        ...guardedEntry(target, note, home, platform),
        advice: "Ask the person to make this change themselves, outside Codex.",
    });
    const secret = (target: string, note: string): ProtectedPath => secretEntry(target, note, home, platform);
    const configDirs = [configDir];
    if (home !== "" && isAbsolute(home)) {
        const defaultDir = paths.join(home, ".codex");
        if (defaultDir !== configDir) configDirs.push(defaultDir);
    }
    const own = configDirs.flatMap((dir) => [
        ...GUARDED.map((name) => guarded(paths.join(dir, name), "Codex's settings, prompts and rules")),
    ]);
    const logins =
        input.llmAuth === "scoped-credential" || input.llmAuth === "direct"
            ? []
            : configDirs.map((dir) => secret(paths.join(dir, "auth.json"), "Codex's login"));
    const approvals =
        stateDir === undefined || stateDir === ""
            ? []
            : [secret(paths.join(stateDir, "approvals"), "Jig pending approvals and previews")];
    const folders = [...new Set([paths.resolve(cwd), ...projectFoldersBelowHome(cwd, home, platform)])];
    const project = folders.flatMap((folder) =>
        PROJECT_GUARDED.map((name) => guarded(paths.join(folder, ...name.split("/")), "it sets what Codex runs")),
    );
    return [...own, ...logins, ...approvals, ...project];
}
