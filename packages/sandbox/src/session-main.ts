// Standalone program entry for a headless outer session: reads a JSON plan on stdin, loads jig.json, and runs
// `runOuterSession`. Used by future headless launchers and the CLI build (`dist/jig-session.mjs`).
import { readFileSync } from "node:fs";
import { configFile, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { runOuterSession } from "./session.ts";
import type { OuterGatewayCommand, OuterSessionOptions } from "./session.ts";

interface SessionPlan {
    sessionRoot?: unknown;
    cwd?: unknown;
    home?: unknown;
    agent?: unknown;
    argv?: unknown;
    configDir?: unknown;
    stateDir?: unknown;
    extraWritableRoots?: unknown;
    forbiddenRootContains?: unknown;
    extraReadOnly?: unknown;
    roleReadOnly?: unknown;
    interactive?: unknown;
    markerFile?: unknown;
    sandboxEnv?: unknown;
    neededReadPaths?: unknown;
    nodePath?: unknown;
    gatewayCommand?: unknown;
}

function text(value: unknown, name: string): string {
    if (typeof value !== "string" || value === "" || value.includes("\0")) {
        throw new TypeError(`${name} must be a non-empty string without NUL`);
    }
    return value;
}

function strings(value: unknown, name: string): string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.some((one) => typeof one !== "string" || one.includes("\0"))) {
        throw new TypeError(`${name} must be a list of strings without NUL`);
    }
    return value as string[];
}

function stringsRecord(value: unknown, name: string): Record<string, string> | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new TypeError(`${name} must be an object of strings`);
    }
    const out: Record<string, string> = {};
    for (const [key, item] of Object.entries(value)) {
        if (typeof item !== "string" || item.includes("\0")) throw new TypeError(`${name}.${key} must be a string`);
        out[key] = item;
    }
    return out;
}

function gateway(value: unknown): OuterGatewayCommand | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new TypeError("gatewayCommand must be an object");
    }
    const raw = value as Record<string, unknown>;
    const program = text(raw.program, "gatewayCommand.program");
    const args = strings(raw.args, "gatewayCommand.args");
    const cwd = raw.cwd === undefined ? undefined : text(raw.cwd, "gatewayCommand.cwd");
    const stderr = raw.stderr;
    if (stderr !== undefined && stderr !== "inherit" && stderr !== "pipe" && stderr !== "ignore") {
        throw new TypeError("gatewayCommand.stderr must be inherit, pipe or ignore");
    }
    return {
        program,
        ...(args === undefined ? {} : { args }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(stderr === undefined ? {} : { stderr }),
    };
}

function planOptions(plan: SessionPlan): OuterSessionOptions {
    const sessionRoot = text(plan.sessionRoot, "sessionRoot");
    const configDir = text(plan.configDir, "configDir");
    const stateDir = text(plan.stateDir, "stateDir");
    const agent = text(plan.agent, "agent");
    const argv = strings(plan.argv, "argv");
    if (argv === undefined || argv.length === 0) throw new TypeError("argv must hold at least one element");
    const config = loadPolicyConfig({ file: configFile(configDir) });
    if (config.problems.length > 0) throw new Error("jig.json has configuration problems — run `jig doctor`");
    const extraWritableRoots = strings(plan.extraWritableRoots, "extraWritableRoots");
    const forbiddenRootContains = strings(plan.forbiddenRootContains, "forbiddenRootContains");
    const extraReadOnly = strings(plan.extraReadOnly, "extraReadOnly");
    const neededReadPaths = strings(plan.neededReadPaths, "neededReadPaths");
    const sandboxEnv = stringsRecord(plan.sandboxEnv, "sandboxEnv");
    const markerFile = plan.markerFile === undefined ? undefined : text(plan.markerFile, "markerFile");
    const nodePath = plan.nodePath === undefined ? undefined : text(plan.nodePath, "nodePath");
    const cwd = plan.cwd === undefined ? undefined : text(plan.cwd, "cwd");
    const home = plan.home === undefined ? undefined : text(plan.home, "home");
    const gatewayCommand = gateway(plan.gatewayCommand);
    return {
        sessionRoot,
        config,
        configDir,
        stateDir,
        agent,
        argv,
        ...(cwd === undefined ? {} : { cwd }),
        ...(home === undefined ? {} : { home }),
        ...(extraWritableRoots === undefined ? {} : { extraWritableRoots }),
        ...(forbiddenRootContains === undefined ? {} : { forbiddenRootContains }),
        ...(extraReadOnly === undefined ? {} : { extraReadOnly }),
        ...(neededReadPaths === undefined ? {} : { neededReadPaths }),
        ...(sandboxEnv === undefined ? {} : { sandboxEnv }),
        ...(markerFile === undefined ? {} : { markerFile }),
        ...(nodePath === undefined ? {} : { nodePath }),
        ...(plan.roleReadOnly === true ? { roleReadOnly: true } : {}),
        ...(plan.interactive === true ? { interactive: true } : {}),
        ...(gatewayCommand === undefined ? {} : { gatewayCommand }),
    };
}

async function main(): Promise<void> {
    let plan: SessionPlan;
    try {
        const raw = readFileSync(0, "utf8");
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new TypeError("the session plan must be a JSON object");
        }
        plan = parsed as SessionPlan;
    } catch (error) {
        process.stderr.write(`jig-session: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 2;
        return;
    }
    try {
        const result = await runOuterSession(planOptions(plan));
        process.exitCode = result.code ?? 1;
    } catch (error) {
        process.stderr.write(`jig-session: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
    }
}

void main();
