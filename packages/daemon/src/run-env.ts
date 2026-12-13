// The environment of an agent the daemon starts, built from nothing. The daemon's own environment came from whatever
// shell started it, maybe an agent's, so nothing passes by default: not `NODE_OPTIONS`, `LD_*` or `DYLD_*` (code to
// run), not `CLAUDECODE` or `CLAUDE_CODE_*` (a live session's token among them), not `ANTHROPIC_API_KEY` (a key would
// sit in every child), not a parent agent's `JIG_PARENT_SESSION`, `JIG_AGENT_ROLE` or `JIG_CONDITION` (they would
// stamp every record of the run), and not `DISPLAY` or `BROWSER` (an agent with no screen has no browser to open).
//
// What passes: the person's identity and locale, their SSH agent, a temporary folder and a login shell that check out,
// a `PATH` with nothing inside the target repository or the folder the daemon was started from (a repository's
// `node_modules/.bin` must not supply `node`, which the agent's hooks run), Jig's own folders and the run's id and
// ticket. A launcher may add a few named values on top, such as the agent's profile folder; any other name is refused.
import { readFileSync } from "node:fs";
import path from "node:path";
import { daemonSearchPath, inside } from "./env.ts";

/** Copied from the daemon's environment as they are. */
const COPY = ["HOME", "USER", "LOGNAME", "LANG", "TZ", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR"];
const LOCALE = /^LC_[A-Z_]{1,32}$/;
/** What a launcher may add: the agent's profile folder, and the settings a cloud or a corporate network needs. Never a
 *  secret: each is a literal from the launcher or the person's configuration. */
export const AGENT_ENV_ADDITIONS: ReadonlySet<string> = new Set([
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "AWS_REGION",
    "AWS_PROFILE",
    "CLOUD_ML_REGION",
    "ANTHROPIC_VERTEX_PROJECT_ID",
    "ANTHROPIC_MODEL",
    "HTTPS_PROXY",
    "NO_PROXY",
    "NODE_EXTRA_CA_CERTS",
]);
/** Additions that name a folder or a file, and so must be absolute. */
const PATH_ADDITIONS = new Set(["CLAUDE_CONFIG_DIR", "NODE_EXTRA_CA_CERTS"]);
const MAX_VALUE = 4096;

export class RunEnvError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "RunEnvError";
    }
}

export interface RunEnvInput {
    /** The daemon's environment. */
    env: NodeJS.ProcessEnv;
    /** The folder the daemon was started from. */
    startCwd: string;
    /** The target repository's real top-level folder. */
    repo: string;
    stateDir: string;
    configDir: string;
    runId: string;
    ticket: string;
    /** What the launcher adds. */
    additions?: Readonly<Record<string, string>>;
    /** The login shells `SHELL` may name. Default: `/etc/shells`. */
    shells?: readonly string[];
}

/** The shells `/etc/shells` lists. */
export function readShells(file = "/etc/shells"): string[] {
    try {
        return readFileSync(file, "utf8")
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("/"));
    } catch {
        return [];
    }
}

const plain = (value: string | undefined): value is string =>
    value !== undefined && value !== "" && value.length <= MAX_VALUE && !value.includes("\0");

export function buildRunEnv(input: RunEnvInput): Record<string, string> {
    const { env, repo } = input;
    const out: Record<string, string> = {};
    for (const name of COPY) {
        const value = env[name];
        if (plain(value)) out[name] = value;
    }
    for (const [name, value] of Object.entries(env)) {
        if (LOCALE.test(name) && plain(value)) out[name] = value;
    }
    const tmp = env.TMPDIR;
    if (plain(tmp) && path.isAbsolute(tmp) && !inside(path.resolve(tmp), repo)) out.TMPDIR = tmp;
    const shell = env.SHELL;
    if (plain(shell) && path.isAbsolute(shell) && (input.shells ?? readShells()).includes(shell)) out.SHELL = shell;
    const searchPath = daemonSearchPath(daemonSearchPath(env.PATH, input.startCwd), repo);
    if (searchPath !== "") out.PATH = searchPath;
    for (const [name, value] of Object.entries(input.additions ?? {})) {
        if (!AGENT_ENV_ADDITIONS.has(name)) throw new RunEnvError(`the launcher may not set ${name} for an agent`);
        if (!plain(value) || /[\r\n]/.test(value))
            throw new RunEnvError(`the launcher gave ${name} a value that is not one line`);
        if (PATH_ADDITIONS.has(name) && !path.isAbsolute(value))
            throw new RunEnvError(`${name} must be an absolute path`);
        out[name] = value;
    }
    out.JIG_STATE_DIR = input.stateDir;
    out.JIG_CONFIG_DIR = input.configDir;
    out.JIG_RUN_ID = input.runId;
    out.JIG_TICKET = input.ticket;
    return out;
}
