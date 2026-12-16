// Trust checks, trusted binary/profile resolution, runtime profile folders and the temporary read-only outer plugin
// overlay. Internal helpers for `outer-session.ts`, kept in their own file so each stays small; nothing reaches the
// pure hook or `src/index.ts`.
import {
    chmodSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { ADAPTER_VERSION } from "./setup.ts";

type Json = Record<string, unknown>;

const RUNTIME_SUBDIRS = [
    "projects",
    "todos",
    "shell-snapshots",
    "session-env",
    "debug",
    "statsig",
    "cache",
    "backups",
    "file-history",
    "tasks",
    "plans",
];

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function isInside(child: string, parent: string): boolean {
    const rel = path.relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function canonical(file: string): string {
    try {
        return realpathSync(file);
    } catch {
        return path.resolve(file);
    }
}

export interface TrustInput {
    readonly uid: number | undefined;
    readonly sessionRootReal: string;
}

export function trustedProgram(fileRaw: string, label: string, input: TrustInput): string {
    if (!path.isAbsolute(fileRaw)) {
        throw new Error(`${label} ${fileRaw} is not an absolute path; relative paths are refused`);
    }
    let real: string;
    let stat: ReturnType<typeof statSync>;
    try {
        real = realpathSync(fileRaw);
        stat = statSync(real);
    } catch (error) {
        throw new Error(`${label} ${fileRaw} was not found: ${messageOf(error)}`);
    }
    if (!stat.isFile()) throw new Error(`${label} ${fileRaw} is not a file`);
    if ((stat.mode & 0o002) !== 0) throw new Error(`${label} ${real} is world-writable`);
    if (input.uid !== undefined && stat.uid !== input.uid && stat.uid !== 0) {
        throw new Error(`${label} ${real} belongs to another user`);
    }
    if (isInside(real, input.sessionRootReal)) {
        throw new Error(`${label} ${real} is inside the session folder`);
    }
    return real;
}

export interface ResolveClaudeOptions {
    readonly claudeCommand?: string;
    readonly claudePath?: string;
}

export function resolveClaude(options: ResolveClaudeOptions, env: NodeJS.ProcessEnv, trust: TrustInput): string {
    const explicit = options.claudeCommand ?? options.claudePath;
    if (explicit !== undefined) return trustedProgram(explicit, "claude", trust);
    let lastProblem: string | undefined;
    for (const folder of (env.PATH ?? "").split(path.delimiter)) {
        if (folder === "" || !path.isAbsolute(folder)) continue;
        const candidate = path.join(folder, "claude");
        try {
            if (!statSync(candidate).isFile()) continue;
        } catch {
            continue;
        }
        try {
            return trustedProgram(candidate, "claude", trust);
        } catch (error) {
            lastProblem = messageOf(error);
        }
    }
    throw new Error(
        lastProblem ?? "claude was not found on the trusted PATH; set agents.claude-code.command in jig.json",
    );
}

export function trustedProfile(profileRaw: string, input: TrustInput): { real: string; ownedByUser: boolean } {
    if (!path.isAbsolute(profileRaw)) {
        throw new Error(`the Claude Code profile ${profileRaw} is not an absolute path`);
    }
    let real: string;
    let stat: ReturnType<typeof statSync>;
    try {
        real = realpathSync(profileRaw);
        stat = statSync(real);
    } catch (error) {
        throw new Error(`the Claude Code profile ${profileRaw} is not a folder: ${messageOf(error)}`);
    }
    if (!stat.isDirectory()) throw new Error(`the Claude Code profile ${profileRaw} is not a folder`);
    if (input.uid !== undefined && stat.uid !== input.uid && stat.uid !== 0) {
        throw new Error(`the Claude Code profile ${real} belongs to another user`);
    }
    if ((stat.mode & 0o022) !== 0) {
        throw new Error(`the Claude Code profile ${real} can be changed by other users`);
    }
    if (isInside(real, input.sessionRootReal)) {
        throw new Error(`the Claude Code profile ${real} is inside the session folder`);
    }
    return { real, ownedByUser: input.uid === undefined || stat.uid === input.uid };
}

export function profileRuntimeRoots(profileReal: string, uid: number | undefined, ownedByUser: boolean): string[] {
    const roots: string[] = [];
    for (const name of RUNTIME_SUBDIRS) {
        const dir = path.join(profileReal, name);
        if (!existsSync(dir) && ownedByUser) {
            try {
                mkdirSync(dir, { mode: 0o700 });
                chmodSync(dir, 0o700);
            } catch {
                // A runtime folder that cannot be made is simply not mounted.
            }
        }
        let real: string;
        let stat: ReturnType<typeof statSync>;
        try {
            if (lstatSync(dir).isSymbolicLink()) continue;
            real = realpathSync(dir);
            stat = statSync(real);
        } catch {
            continue;
        }
        if (!stat.isDirectory() || !isInside(real, profileReal)) continue;
        if (uid !== undefined && stat.uid !== uid) continue;
        roots.push(real);
    }
    return [...new Set(roots)];
}

function hookHandler(nodePath: string, hookOuterPath: string, timeout: boolean, block = false): Json {
    return {
        type: "command",
        command: nodePath,
        args: [hookOuterPath],
        ...(timeout ? { timeout: 10 } : {}),
        ...(block ? { onFailure: "block" } : {}),
    };
}

function outerHooks(nodePath: string, hookOuterPath: string): Json {
    return {
        hooks: {
            SessionStart: [{ hooks: [hookHandler(nodePath, hookOuterPath, false)] }],
            PreToolUse: [{ matcher: "*", hooks: [hookHandler(nodePath, hookOuterPath, true, true)] }],
            PostToolUse: [{ matcher: "*", hooks: [hookHandler(nodePath, hookOuterPath, true)] }],
            PostToolUseFailure: [{ matcher: "*", hooks: [hookHandler(nodePath, hookOuterPath, true)] }],
            Stop: [{ hooks: [hookHandler(nodePath, hookOuterPath, true)] }],
            SubagentStop: [{ hooks: [hookHandler(nodePath, hookOuterPath, true)] }],
            SessionEnd: [{ hooks: [hookHandler(nodePath, hookOuterPath, true)] }],
        },
    };
}

function lockTree(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            lockTree(full);
            chmodSync(full, 0o500);
        } else {
            chmodSync(full, 0o400);
        }
    }
}

export function unlockTree(dir: string): void {
    try {
        chmodSync(dir, 0o700);
    } catch {
        return;
    }
    let entries: { name: string; isDirectory(): boolean }[];
    try {
        entries = readdirSync(dir, { withFileTypes: true, encoding: "utf8" });
    } catch {
        return;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) unlockTree(full);
        else {
            try {
                chmodSync(full, 0o600);
            } catch {
                // Already gone or not ours.
            }
        }
    }
}

export interface OverlayInput {
    readonly tempRoot: string;
    readonly nodePath: string;
    readonly hookOuterPath: string;
    readonly mcpBridgePath: string;
    readonly mcpSock: string;
    readonly skillsDir: string;
}

export function createOverlay(input: OverlayInput): { root: string; pluginDir: string } {
    const root = mkdtempSync(path.join(input.tempRoot, "jig-s-"));
    chmodSync(root, 0o700);
    const pluginDir = path.join(root, "plugin");
    const dotPlugin = path.join(pluginDir, ".claude-plugin");
    const hooksDir = path.join(pluginDir, "hooks");
    try {
        mkdirSync(dotPlugin, { recursive: true, mode: 0o700 });
        mkdirSync(hooksDir, { recursive: true, mode: 0o700 });
        const plugin = {
            name: "jig",
            version: ADAPTER_VERSION,
            description:
                "Jig governs what Claude Code does in an outer sandbox session: one policy for every tool call.",
            author: { name: "Jig Contributors" },
            mcpServers: {
                gateway: {
                    command: input.nodePath,
                    args: [input.mcpBridgePath, "--socket", input.mcpSock],
                },
            },
            skills: "./skills",
            hooks: "./hooks/hooks.json",
        };
        writeFileSync(path.join(dotPlugin, "plugin.json"), `${JSON.stringify(plugin, null, 2)}\n`, { mode: 0o600 });
        writeFileSync(
            path.join(hooksDir, "hooks.json"),
            `${JSON.stringify(outerHooks(input.nodePath, input.hookOuterPath), null, 2)}\n`,
            { mode: 0o600 },
        );
        cpSync(input.skillsDir, path.join(pluginDir, "skills"), { recursive: true, dereference: true });
        lockTree(pluginDir);
        chmodSync(pluginDir, 0o500);
        return { root, pluginDir };
    } catch (error) {
        unlockTree(pluginDir);
        rmSync(root, { recursive: true, force: true });
        throw error;
    }
}
