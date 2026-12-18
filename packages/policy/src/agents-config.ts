// The `agents` section of jig.json: the profile folder each agent reads, and the program and variables Claude Code's
// launcher may use. Validation here covers `configDir` for every agent; the Claude Code adapter validates the rest of
// its own entry when the launcher reads it. Paths are expanded against the person's home folder, never resolved against
// the folder of a file.
import { resolve } from "node:path";
import { printable } from "./config-parse.ts";
import { expandProtected, isListablePath } from "./protected-paths.ts";
import type { LoadedPolicyConfig } from "./extends.ts";
import { isObject, unknownFieldMessage } from "./values.ts";

const MAX_PATH_CHARS = 4096;
const CONTROL = /[\x00-\x1f\x7f]/;
const PLACEHOLDER = /^\$\{[^}]*\}$/;
const ONLY_CONFIG_DIR = ["configDir"];
const AGENT_KEYS: Readonly<Record<string, readonly string[]>> = {
    "claude-code": ["configDir", "command", "env"],
    pi: ONLY_CONFIG_DIR,
    opencode: ONLY_CONFIG_DIR,
};
const DIR_PROBLEM = "must be an absolute folder, or one in ~/";

export type Fail = (key: string, message: string) => void;

/** A folder as `agents.<agent>.configDir` writes it: an absolute path or one starting `~/`, else undefined. */
export function parseAgentConfigDirValue(raw: unknown, home: string): string | undefined {
    if (typeof raw !== "string" || raw === "" || raw.length > MAX_PATH_CHARS || CONTROL.test(raw)) return undefined;
    const text = raw.trim();
    if (text === "" || PLACEHOLDER.test(text) || !isListablePath(text)) return undefined;
    const expanded = expandProtected(text, home);
    return expanded === undefined ? undefined : resolve(expanded);
}

/** Checks the `agents` section of one file. A message names a key, never a value. */
export function checkAgentsSection(raw: unknown, fail: Fail): void {
    if (raw === undefined || raw === null) return;
    if (!isObject(raw)) {
        fail("agents", "must be an object of agents by name");
        return;
    }
    for (const [agent, entry] of Object.entries(raw)) {
        const at = `agents.${printable(agent)}`;
        if (!isObject(entry)) {
            fail(at, "must be an object");
            continue;
        }
        const allowed = AGENT_KEYS[agent] ?? ONLY_CONFIG_DIR;
        for (const key of Object.keys(entry)) {
            if (!allowed.includes(key)) fail(`${at}.${printable(key)}`, unknownFieldMessage(key, allowed));
        }
        const value = entry.configDir;
        if (value === undefined) continue;
        if (typeof value !== "string" || value === "" || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) {
            fail(`${at}.configDir`, "must be an absolute folder, or one in ~/");
            continue;
        }
        const text = value.trim();
        if (text === "" || /^\$\{[^}]*\}$/.test(text) || !isListablePath(text)) {
            fail(`${at}.configDir`, "must be an absolute folder, or one in ~/");
        }
    }
}

const pickEntry = (sections: Readonly<Record<string, unknown>>, agent: string): unknown => {
    const agents = sections.agents;
    return isObject(agents) ? agents[agent] : undefined;
};

/**
 * The profile folder `agents.<agent>.configDir` names in the merged `jig.json`: the person's own value over the extended
 * files' one. Undefined when it is not set, or is not a valid absolute or `~/` folder.
 */
export function configuredAgentConfigDir(
    jig: Pick<LoadedPolicyConfig, "sectionDefaults" | "sections">,
    agent: string,
    home: string,
): string | undefined {
    const theirs = pickEntry(jig.sectionDefaults, agent);
    const mine = pickEntry(jig.sections, agent);
    const merged = isObject(theirs) && isObject(mine) ? { ...theirs, ...mine } : (mine ?? theirs);
    return isObject(merged) ? parseAgentConfigDirValue(merged.configDir, home) : undefined;
}
