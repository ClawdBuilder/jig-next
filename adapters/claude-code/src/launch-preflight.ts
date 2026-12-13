// What the daemon checks before it starts Claude Code for a run, at every start and every resume: that the profile the run
// uses has Jig set up as `jig doctor` would want it, that no managed setting turns Jig's hooks off, and that `claude`
// and `node` are real programs outside the checkout. The pinned flags of the launch are the gate; this makes sure they
// land on a profile that can hold them. It refuses rather than warns: nobody watches a run start.
import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative } from "node:path";
import type { LaunchSpec } from "@clawdbuilder/jig-protocol";
import { doctor, isOlder, MINIMUM_CLAUDE_CODE } from "./doctor.ts";
import { readTextIfAny } from "./files.ts";
import type { ProgramRunner } from "./install.ts";
import type { ClaudeLaunchSettings } from "./launch-config.ts";

/** The Node the plugin's hooks and gateway need: they are `"command": "node"`, found on the agent's `PATH`. */
export const MINIMUM_NODE = "22.19.0";
/** Doctor's warnings that would leave a run ungoverned, refused at launch. */
const REFUSED_WARNINGS = new Set(["Claude Code", "Sandbox", "Deny rules", "Jig plugin"]);
const MANAGED_DIRS: Partial<Record<NodeJS.Platform, string>> = {
    linux: "/etc/claude-code",
    darwin: "/Library/Application Support/ClaudeCode",
};

export interface PreflightInput {
    spec: LaunchSpec;
    /** The environment the daemon built for the run, before the launcher's additions. */
    env: Readonly<Record<string, string>>;
    settings: ClaudeLaunchSettings;
    /** The folder of the `jig.json` the daemon serves. */
    jigConfigDir: string;
    stateDir: string;
    home: string;
    run: ProgramRunner;
    /** Managed settings' folder; null: none. Default: the platform's. */
    managedDir?: string | null;
    uid?: number;
    platform?: NodeJS.Platform;
}

export interface Prepared {
    /** The real path of the `claude` program. */
    readonly file: string;
    /** The real path of the profile folder. */
    readonly profile: string;
}

const isInside = (child: string, parent: string): boolean => {
    const rel = relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A folder or program the run trusts: this user's or root's, and not writable outside that. A private profile folder
 *  refuses group-write too (`0o022`); an installed program (`node`, `claude`) allows group-write (`0o002` only) so
 *  common installs under user-private groups, Homebrew and CI toolcaches (`0775`) still work. */
function ownedProblem(file: string, what: string, uid: number | undefined, forbiddenMode: number): string | undefined {
    const stat = statSync(file);
    if (uid !== undefined && stat.uid !== uid && stat.uid !== 0) return `${what} ${file} belongs to another user`;
    if ((stat.mode & forbiddenMode) !== 0) return `${what} ${file} can be changed by other users`;
    return undefined;
}

function profileOf(input: PreflightInput, problems: string[]): string | undefined {
    const named = input.spec.profile.claudeConfigDir;
    if (named === undefined || !isAbsolute(named)) {
        problems.push("the run names no Claude Code profile folder (claudeConfigDir)");
        return undefined;
    }
    let real: string;
    try {
        real = realpathSync(named);
        if (!statSync(real).isDirectory()) throw new Error("not a folder");
    } catch (error) {
        problems.push(`the Claude Code profile ${named} is not a folder: ${message(error)}`);
        return undefined;
    }
    const owned = ownedProblem(real, "the Claude Code profile", input.uid, 0o022);
    if (owned !== undefined) problems.push(owned);
    if (isInside(real, input.spec.repo)) problems.push(`the Claude Code profile ${real} is inside the checkout`);
    const settings = join(real, "settings.json");
    try {
        const parsed: unknown = JSON.parse(readTextIfAny(settings) ?? "");
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
    } catch (error) {
        problems.push(
            `${settings} is not a JSON object (${message(error)}): Claude Code would ignore it, and Jig's deny rules with it`,
        );
    }
    return problems.length === 0 ? real : undefined;
}

/** Managed settings beat the flags of the launch, so one that turns hooks off is refused here. */
export function managedProblems(dir: string | null | undefined): string[] {
    if (dir === null || dir === undefined) return [];
    const files = [join(dir, "managed-settings.json")];
    try {
        const extra = join(dir, "managed-settings.d");
        for (const name of readdirSync(extra).sort()) if (name.endsWith(".json")) files.push(join(extra, name));
    } catch {
        // No such folder.
    }
    const problems: string[] = [];
    for (const file of files) {
        let text: string | undefined;
        let value: Record<string, unknown>;
        try {
            text = readTextIfAny(file);
            if (text === undefined) continue;
            value = JSON.parse(text) as Record<string, unknown>;
        } catch (error) {
            problems.push(
                `the managed settings ${file} cannot be read (${message(error)}), so Jig cannot tell whether hooks run`,
            );
            continue;
        }
        if (value?.disableAllHooks === true) problems.push(`the managed settings ${file} turn every hook off`);
        if (value?.allowManagedHooksOnly === true) {
            problems.push(`the managed settings ${file} allow only managed hooks, so Jig's would not run`);
        }
    }
    return problems;
}

/** The first file of that name on `PATH`, absolute entries only. */
function onPath(name: string, path: string | undefined): string | undefined {
    for (const folder of (path ?? "").split(delimiter)) {
        if (!isAbsolute(folder)) continue;
        try {
            const file = join(folder, name);
            if (statSync(file).isFile()) return file;
        } catch {
            // Not here.
        }
    }
    return undefined;
}

function programOf(
    input: PreflightInput,
    name: string,
    given: string | undefined,
    problems: string[],
): string | undefined {
    const found = given ?? onPath(name, input.env.PATH);
    if (found === undefined) {
        problems.push(
            `${name} is not on the PATH the run gets${name === "claude" ? "; set agents.claude-code.command in jig.json" : ""}`,
        );
        return undefined;
    }
    let real: string;
    try {
        lstatSync(found);
        real = realpathSync(found);
        if (!statSync(real).isFile()) throw new Error("not a file");
    } catch (error) {
        problems.push(`${name} at ${found} cannot be used: ${message(error)}`);
        return undefined;
    }
    const owned = ownedProblem(real, name, input.uid, 0o002);
    if (owned !== undefined) problems.push(owned);
    if (isInside(real, input.spec.repo)) problems.push(`${name} at ${real} is inside the checkout`);
    return owned === undefined && !isInside(real, input.spec.repo) ? real : undefined;
}

async function nodeProblem(input: PreflightInput, node: string): Promise<string | undefined> {
    try {
        const version = /\d+\.\d+\.\d+/.exec(await input.run(node, ["--version"], { ...input.env }))?.[0];
        if (version === undefined) return `${node} --version said no version`;
        if (isOlder(version, MINIMUM_NODE))
            return `node ${version} is older than ${MINIMUM_NODE}, which Jig's hooks need`;
    } catch (error) {
        return `${node} --version failed: ${message(error)}`;
    }
    return undefined;
}

/** Every problem; none means go, with what the launch needs. */
export async function launchPreflight(input: PreflightInput): Promise<{ problems: string[]; prepared?: Prepared }> {
    const problems: string[] = [];
    const profile = profileOf(input, problems);
    problems.push(
        ...managedProblems(
            input.managedDir === undefined ? MANAGED_DIRS[input.platform ?? process.platform] : input.managedDir,
        ),
    );
    const claude = programOf(input, "claude", input.settings.command, problems);
    const node = programOf(input, "node", undefined, problems);
    if (node !== undefined) {
        const problem = await nodeProblem(input, node);
        if (problem !== undefined) problems.push(problem);
    }
    if (profile === undefined || claude === undefined) return { problems };
    const run: ProgramRunner = (file, args, env) => input.run(file === "claude" ? claude : file, args, env);
    const env = { ...input.env, CLAUDE_CONFIG_DIR: profile };
    const lines = await doctor(
        { env, cwd: input.spec.repo, configDir: input.jigConfigDir, stateDir: input.stateDir },
        { run, home: input.home },
    );
    for (const line of lines) {
        if (line.status === "error" || (line.status === "warn" && REFUSED_WARNINGS.has(line.label))) {
            problems.push(`${line.label}: ${line.detail}${line.fix === undefined ? "" : ` (${line.fix})`}`);
        }
    }
    return problems.length === 0 ? { problems, prepared: { file: claude, profile } } : { problems };
}

export { MINIMUM_CLAUDE_CODE };
