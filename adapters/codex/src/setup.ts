// Setting Jig up for Codex and taking it out again. A plan only reads. Applying it writes `jig.json` when there is none,
// adds Jig's marked `[mcp_servers.jig]` block to `config.toml`, and keeps a list of exactly what it did, which is all
// that removal works from. The list is the one every Jig adapter writes, with one entry for each agent.
import { rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { configFile, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentSetupContext, SetupChange, SetupManifest } from "@clawdbuilder/jig-protocol";
import { readTextIfAny, writeWhole } from "./files.ts";
import { CODEX_AGENT_NAME } from "./install.ts";
import { codexHomeDir } from "./paths.ts";
import { CodexSettingsError, mergeCodexConfig, unmergeCodexConfig } from "./toml.ts";
import type { CodexConfigMerge, CodexMcpEntry } from "./toml.ts";

export const ADAPTER_VERSION = "0.2.0-beta.2";
const LIST_NAME = "setup-list.json";
const NEW_CONFIG = "{}\n";
export const CODEX_CONFIG_FILE = "config.toml";
export const GATEWAY_BUNDLE = "jig-gateway.mjs";

type ChangeData =
    | { type: "jig-config"; content: string }
    | { type: "codex-config"; entry: CodexMcpEntry }
    | { type: "applied-codex-config" }
    | { type: "manifest" };

function dataOf(change: SetupChange): ChangeData {
    const data = change.data as ChangeData | undefined;
    if (typeof data?.type !== "string") throw new Error(`${change.target}: this is not a change Jig planned`);
    return data;
}

export interface SetupOptions {
    home: string;
    /** The Node program that runs the gateway. */
    nodePath: string;
    /** The folder holding `jig-gateway.mjs`. */
    bundleDir: string;
}

/** `mergeCodexConfig` on a file, with its name on what goes wrong. */
function mergeFile(file: string, entry: CodexMcpEntry): CodexConfigMerge {
    try {
        return mergeCodexConfig(readTextIfAny(file), entry);
    } catch (error) {
        if (!(error instanceof CodexSettingsError)) throw error;
        throw new CodexSettingsError(`${file}: ${error.message}`);
    }
}

/** The folder of `jig.json` when it was named, for the gateway; undefined when it is the default one. */
function namedConfigDir(ctx: AgentSetupContext, home: string): string | undefined {
    const xdg = ctx.env.XDG_CONFIG_HOME;
    const base = xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, ".config");
    const dir = resolve(ctx.configDir);
    return dir === join(base, "jig") ? undefined : dir;
}

export async function planSetup(ctx: AgentSetupContext, options: SetupOptions): Promise<SetupChange[]> {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const codexHome = codexHomeDir(ctx.env, options.home);
    const configToml = join(codexHome, CODEX_CONFIG_FILE);
    const configDir = namedConfigDir(ctx, options.home);
    const entry: CodexMcpEntry = {
        nodePath: options.nodePath,
        gatewayPath: join(options.bundleDir, GATEWAY_BUNDLE),
        ...(configDir === undefined ? {} : { configDir }),
    };
    const changes: SetupChange[] = [];
    if (!jig.exists) {
        const data: ChangeData = { type: "jig-config", content: NEW_CONFIG };
        changes.push({ kind: "write", target: jig.configFile, summary: "Create jig.json with the defaults", data });
    }
    if (mergeFile(configToml, entry).changed) {
        changes.push({
            kind: "merge",
            target: configToml,
            summary: "Add Jig's MCP server (mcp_servers.jig) to Codex's config.toml",
            data: { type: "codex-config", entry } satisfies ChangeData,
        });
    }
    if (changes.length > 0) {
        changes.push({
            kind: "write",
            target: join(ctx.stateDir, LIST_NAME),
            summary: "Record what setup changed, so that it can be removed",
            data: { type: "manifest" } satisfies ChangeData,
        });
    }
    return changes;
}

interface SetupList {
    version: 1;
    agents: Record<string, SetupManifest>;
}

function readList(file: string): SetupList {
    const text = readTextIfAny(file);
    if (text === undefined) return { version: 1, agents: {} };
    let value: Partial<SetupList> | null | undefined;
    try {
        value = JSON.parse(text) as Partial<SetupList> | null;
    } catch {
        value = undefined;
    }
    if (value?.version !== 1 || typeof value.agents !== "object" || value.agents === null) {
        // Writing over it would lose what removal needs.
        throw new Error(`${file} is not a setup list Jig can read; move it aside before setting up again`);
    }
    return value as SetupList;
}

const writeList = (file: string, list: SetupList): void => writeWhole(file, `${JSON.stringify(list, null, 2)}\n`);

/** What setup applied here for Codex, for `removeSetup`. */
export function readCodexSetupManifest(stateDir: string): SetupManifest | undefined {
    return readList(join(stateDir, LIST_NAME)).agents[CODEX_AGENT_NAME];
}

/** Does one change, and says what to record of it: undefined when there was nothing left to do. */
function applyOne(change: SetupChange): SetupChange | undefined {
    const data = dataOf(change);
    const { target, summary, kind } = change;
    if (data.type === "jig-config") {
        // A file that appeared since the plan is the person's.
        if (readTextIfAny(target) !== undefined) return undefined;
        writeWhole(target, data.content);
        return change;
    }
    if (data.type !== "codex-config") throw new Error(`${target}: this is not a change Jig planned`);
    // Merged again with the file as it is now, which may have changed since the plan.
    const merged = mergeFile(target, data.entry);
    if (!merged.changed) return undefined;
    writeWhole(target, merged.text);
    return { kind, target, summary, data: { type: "applied-codex-config" } satisfies ChangeData };
}

function recorded(earlier: readonly SetupChange[], applied: SetupChange): SetupChange[] {
    const data = dataOf(applied);
    const kept = earlier.filter((one) => {
        const before = dataOf(one);
        if (before.type === "manifest") return false;
        return !(one.target === applied.target && before.type === data.type);
    });
    return [...kept, { ...applied, data }];
}

/** Applies planned changes in order. The list is written after each one, so a failure leaves what was done on it. */
export async function applySetup(changes: readonly SetupChange[], now: () => Date): Promise<void> {
    const listChange = changes.find((change) => dataOf(change).type === "manifest");
    // Read before anything is written: a list that cannot be read stops setup while nothing has changed.
    if (listChange !== undefined) readList(listChange.target);
    for (const change of changes) {
        if (change === listChange) continue;
        const applied = applyOne(change);
        if (applied === undefined || listChange === undefined) continue;
        // Read again each time, so that another agent's entry written meanwhile is kept.
        const list = readList(listChange.target);
        list.agents[CODEX_AGENT_NAME] = {
            agent: CODEX_AGENT_NAME,
            version: ADAPTER_VERSION,
            appliedAt: now().toISOString(),
            changes: [...recorded(list.agents[CODEX_AGENT_NAME]?.changes ?? [], applied), listChange],
        };
        writeList(listChange.target, list);
    }
}

function removeOne({ target }: SetupChange, data: ChangeData): void {
    const text = readTextIfAny(target);
    if (text === undefined) return;
    if (data.type === "jig-config") {
        // Once edited it is the person's.
        if (text === data.content) rmSync(target);
        return;
    }
    if (data.type !== "applied-codex-config") throw new Error(`${target}: this is not a change Jig applied`);
    const result = unmergeCodexConfig(text);
    if (result === undefined) rmSync(target, { force: true });
    else if (result !== text) writeWhole(target, result);
}

function forget(file: string): void {
    const list = readList(file);
    delete list.agents[CODEX_AGENT_NAME];
    if (Object.keys(list.agents).length === 0) rmSync(file, { force: true });
    else writeList(file, list);
}

/** Takes out what the manifest lists, newest first, and then the manifest's own entry. What the person changed stays. */
export async function removeSetup(manifest: SetupManifest): Promise<void> {
    if (manifest.agent !== CODEX_AGENT_NAME) {
        throw new Error(`this manifest is for ${manifest.agent}, not ${CODEX_AGENT_NAME}`);
    }
    const lists: string[] = [];
    for (const change of manifest.changes.toReversed()) {
        const data = dataOf(change);
        if (data.type === "manifest") lists.push(change.target);
        else removeOne(change, data);
    }
    for (const file of lists) forget(file);
}
