// Where Pi keeps its files, what of them has to be protected, and where an older Jig kept `jig.json`.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CONFIG_FILE_NAME, guardedEntry, secretEntry } from "@clawdbuilder/jig-policy";
import type { ProtectedPath } from "@clawdbuilder/jig-policy";

export const expandTilde = (path: string, home: string): string =>
    path === "~" || path.startsWith("~/") ? join(home, path.slice(2)) : path;

/** Pi's agent folder: `$PI_CODING_AGENT_DIR` (empty is unset; a leading `~` is the home folder), else `~/.pi/agent`. */
export function piAgentDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
    const named = env.PI_CODING_AGENT_DIR;
    return named === undefined || named === "" ? join(home, ".pi", "agent") : resolve(expandTilde(named, home));
}

function realOf(file: string): string {
    try {
        return realpathSync(file);
    } catch {
        return resolve(file);
    }
}

/**
 * The `jig.json` files, other than the canonical one, where Jig's Pi plugins keep their settings: in Pi's agent folder,
 * and in the Jig home (`~/.jig`, and `$JIG_HOME` when it is set). Only files that are there are given, each once. A
 * link to the canonical file is the canonical file. Nothing is changed.
 */
export function legacyJigConfigPaths(
    env: NodeJS.ProcessEnv,
    home: string,
    piDir: string,
    canonicalConfigFile: string,
): string[] {
    const jigHome = env.JIG_HOME?.trim();
    const folders = [piDir, join(home, ".jig"), ...(jigHome ? [resolve(expandTilde(jigHome, home))] : [])];
    const seen = new Set([realOf(canonicalConfigFile)]);
    return folders.flatMap((folder) => {
        const file = join(folder, CONFIG_FILE_NAME);
        if (!existsSync(file) || seen.has(realOf(file))) return [];
        seen.add(realOf(file));
        return [file];
    });
}

export interface PiProtectedInput {
    /** Pi's agent folder, as `piAgentDir` gives it. */
    piDir: string;
    home: string;
    /** Default: this process's platform. */
    platform?: NodeJS.Platform;
}

const SECRETS = ["auth.json", "mcp-auth.json"];
/** What decides which code Pi runs, where it sends its requests, or what Jig's Pi plugins allow. */
const GUARDED = [
    "settings.json",
    "models.json",
    "mcp.json",
    "trust.json",
    CONFIG_FILE_NAME,
    "extensions",
    "npm",
    "git",
    "themes",
];
/** What Pi loads as instructions, and a person may well ask it to write: a write asks. */
const ASKS = ["skills", "prompts", "agents", "AGENTS.md", "SYSTEM.md", "APPEND_SYSTEM.md"];

/** What only Pi has to protect, to add to the policy engine's defaults. A project's own `.pi` files are among those. */
export function piProtectedPaths({ piDir, home, platform }: PiProtectedInput): ProtectedPath[] {
    const at = (name: string): string => join(piDir, name);
    const guarded = (name: string): ProtectedPath => ({
        ...guardedEntry(at(name), "Pi's settings and code", home, platform),
        advice: "Ask the person to make this change themselves, outside Pi.",
    });
    const asking = (name: string): ProtectedPath => ({
        ...guardedEntry(at(name), "Pi loads it", home, platform),
        advice: "Ask the person to allow the change.",
        ask: true,
    });
    return [
        ...SECRETS.map((name) => secretEntry(at(name), "Pi's login", home, platform)),
        ...GUARDED.map(guarded),
        ...ASKS.map(asking),
    ];
}
