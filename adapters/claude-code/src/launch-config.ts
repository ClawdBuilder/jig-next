// The `agents.claude-code` section of `jig.json`: which Claude Code profile and program the daemon's runs use, and the
// few variables a run may add. `jig.json` is guarded, so an agent cannot change what the daemon starts. Read by `jig work`
// for the profile and by the launcher at every start, so a change applies without restarting the daemon.
//
//   "agents": { "claude-code": { "configDir": "~/.claude-jig", "command": "/usr/local/bin/claude",
//                                "env": { "CLAUDE_CODE_USE_BEDROCK": "1", "AWS_REGION": "eu-west-1" } } }
import { isAbsolute, resolve } from "node:path";
import { configFile, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { folderOption } from "./protected.ts";

/** What a run may add to its environment, as literal values from `jig.json`: never inherited, never a secret. Cloud
 *  providers, a model, a proxy and a company CA. */
export const LAUNCH_ENV_NAMES: readonly string[] = [
    "CLAUDE_CODE_USE_BEDROCK",
    "AWS_REGION",
    "AWS_PROFILE",
    "CLAUDE_CODE_USE_VERTEX",
    "CLOUD_ML_REGION",
    "ANTHROPIC_VERTEX_PROJECT_ID",
    "ANTHROPIC_MODEL",
    "HTTPS_PROXY",
    "NO_PROXY",
    "NODE_EXTRA_CA_CERTS",
];

export interface ClaudeLaunchSettings {
    /** Claude Code's profile folder for runs, `~/` expanded. */
    readonly configDir?: string;
    /** The `claude` program, an absolute path. Default: `claude` on the agent's `PATH`. */
    readonly command?: string;
    readonly env: Readonly<Record<string, string>>;
}

const KEYS = new Set(["configDir", "command", "env"]);
const SECTION = "agents.claude-code";
const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const plain = (value: unknown, most: number): value is string =>
    typeof value === "string" && value !== "" && value.length <= most && !/[\0\r\n]/.test(value);

/** Checks the section. A message names a key, never a value. */
export function parseClaudeLaunchSection(
    raw: unknown,
    home: string,
): { settings: ClaudeLaunchSettings; problems: string[] } {
    const problems: string[] = [];
    const env: Record<string, string> = {};
    if (raw === undefined || raw === null) return { settings: { env }, problems };
    if (!isRecord(raw)) return { settings: { env }, problems: [`${SECTION}: must be an object`] };
    for (const key of Object.keys(raw)) {
        if (!KEYS.has(key)) problems.push(`${SECTION}.${key}: unknown; the keys are configDir, command and env`);
    }
    let configDir: string | undefined;
    if (raw.configDir !== undefined) {
        const expanded = plain(raw.configDir, 4096) ? folderOption(raw.configDir, home) : undefined;
        if (expanded === undefined || !isAbsolute(expanded)) {
            problems.push(`${SECTION}.configDir: must be an absolute folder, or one in ~/`);
        } else configDir = resolve(expanded);
    }
    let command: string | undefined;
    if (raw.command !== undefined) {
        if (!plain(raw.command, 4096) || !isAbsolute(raw.command)) {
            problems.push(`${SECTION}.command: must be an absolute path to the claude program`);
        } else command = resolve(raw.command);
    }
    if (raw.env !== undefined) {
        if (!isRecord(raw.env)) problems.push(`${SECTION}.env: must be an object of variables`);
        else {
            for (const [name, value] of Object.entries(raw.env)) {
                if (!LAUNCH_ENV_NAMES.includes(name)) {
                    problems.push(`${SECTION}.env.${name}: not allowed; the names are ${LAUNCH_ENV_NAMES.join(", ")}`);
                } else if (!plain(value, 4096)) {
                    problems.push(`${SECTION}.env.${name}: must be one line of text`);
                } else env[name] = value;
            }
        }
    }
    return {
        settings: {
            ...(configDir === undefined ? {} : { configDir }),
            ...(command === undefined ? {} : { command }),
            env,
        },
        problems,
    };
}

/** The section as `jig.json` and the files it extends give it: yours over theirs, key by key. */
export function readClaudeLaunchSettings(
    jigConfigDir: string,
    home: string,
): { settings: ClaudeLaunchSettings; problems: string[] } {
    const jig = loadPolicyConfig({ file: configFile(jigConfigDir) });
    if (jig.problems.length > 0) {
        return { settings: { env: {} }, problems: [`${jig.configFile} has problems; run \`jig doctor\``] };
    }
    const pick = (sections: Record<string, unknown>): unknown => {
        const agents = sections.agents;
        return isRecord(agents) ? agents["claude-code"] : undefined;
    };
    const theirs = pick(jig.sectionDefaults);
    const mine = pick(jig.sections);
    const merged = isRecord(theirs) && isRecord(mine) ? { ...theirs, ...mine } : (mine ?? theirs);
    return parseClaudeLaunchSection(merged, home);
}
