// Setting Jig up for OpenCode and taking it out again. A plan only reads. Applying it writes `jig.json` when there is
// none, puts the plugin loader in OpenCode's plugins folder and the sandbox shell `jig-sh` beside OpenCode's settings,
// adds Jig's MCP server to `opencode.json` (never `opencode.jsonc`), and keeps a list of exactly what it did, which is
// all that removal works from. The list is the one every Jig adapter writes, with one entry for each agent.
import { chmodSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { configFile, configuredAgentConfigDir, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentSetupContext, SetupChange, SetupManifest } from "@clawdbuilder/jig-protocol";
import { readTextIfAny, writeWhole } from "./files.ts";
import { OPENCODE_AGENT_NAME } from "./install.ts";
import {
    isJigLoader,
    isJigShim,
    loaderText,
    PLUGIN_FILE_NAME,
    PROXY_BUNDLE,
    SHIM_BUNDLE,
    SHIM_FILE_NAME,
    shimText,
} from "./loader.ts";
import { jigServerEntry } from "./mcp-entry.ts";
import type { JigServerEntry } from "./mcp-entry.ts";
import { opencodeConfigDir } from "./paths.ts";
import { mergeOpenCodeConfig, OpenCodeSettingsError, unmergeOpenCodeConfig } from "./settings.ts";
import type { OpenCodeApplied, OpenCodeConfigMerge, PermissionRule } from "./settings.ts";

const ADAPTER_VERSION = "0.2.0-beta.2";
const LIST_NAME = "setup-list.json";
const NEW_CONFIG = "{}\n";
export const CONFIG_FILE = "opencode.json";
export const PLUGIN_BUNDLE = "jig-plugin.js";
export const GATEWAY_BUNDLE = "jig-gateway.mjs";

type ChangeData =
    | { type: "jig-config"; content: string }
    | { type: "opencode-plugin"; content: string }
    | { type: "applied-opencode-plugin" }
    | { type: "opencode-shim"; content: string }
    | { type: "applied-opencode-shim" }
    | { type: "opencode-config"; entry: JigServerEntry; allowGatewayTools: boolean }
    | ({ type: "applied-opencode-config" } & OpenCodeApplied)
    | { type: "manifest" };

export interface SetupOptions {
    home: string;
    /** The Node program that runs the gateway. */
    nodePath: string;
    /** The folder of `jig-plugin.js` and `jig-gateway.mjs`. */
    bundleDir: string;
    allowGatewayTools: boolean;
}

function dataOf(change: SetupChange): ChangeData {
    const data = change.data as ChangeData | undefined;
    if (typeof data?.type !== "string") throw new Error(`${change.target}: this is not a change Jig planned`);
    return data;
}

/** `mergeOpenCodeConfig` on a file, with its name on what goes wrong. */
function mergeFile(file: string, entry: JigServerEntry, allowGatewayTools: boolean): OpenCodeConfigMerge {
    try {
        return mergeOpenCodeConfig(readTextIfAny(file), { entry, allowGatewayTools });
    } catch (error) {
        if (!(error instanceof OpenCodeSettingsError)) throw error;
        throw new OpenCodeSettingsError(`${file}: ${error.message}`);
    }
}

/** A plugin file of that name that is not Jig's loader is the person's. */
function refuseTheirs(file: string): string | undefined {
    const text = readTextIfAny(file);
    if (text !== undefined && !isJigLoader(text)) {
        throw new OpenCodeSettingsError(`${file} is a plugin Jig did not write; rename or remove it to set Jig up`);
    }
    return text;
}

/** A `jig-sh` that is not Jig's is the person's. */
function refuseTheirShim(file: string): string | undefined {
    const text = readTextIfAny(file);
    if (text !== undefined && !isJigShim(text)) {
        throw new OpenCodeSettingsError(`${file} is a file Jig did not write; rename or remove it to set Jig up`);
    }
    return text;
}

/** The folder of `jig.json` when it was named, for the gateway and the plugin; undefined when it is the default one,
 *  which both find on their own. */
function namedConfigDir(ctx: AgentSetupContext, home: string): string | undefined {
    const xdg = ctx.env.XDG_CONFIG_HOME;
    const base = xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, ".config");
    const dir = resolve(ctx.configDir);
    return dir === join(base, "jig") ? undefined : dir;
}

/** npx runs a package from its cache (`~/.npm/_npx/<hash>/node_modules`), which npm empties when it likes. Setup points
 *  OpenCode at the bundles by their path, so bundles there would vanish from under it. */
export function isNpxCache(dir: string): boolean {
    return resolve(dir).split(/[\\/]/).includes("_npx");
}

export async function planSetup(ctx: AgentSetupContext, options: SetupOptions): Promise<SetupChange[]> {
    if (isNpxCache(options.bundleDir)) {
        throw new OpenCodeSettingsError(
            `Jig's bundles are in npx's cache (${options.bundleDir}), which npm clears: OpenCode would lose its plugin and gateway. Install the CLI with \`npm install -g @clawdbuilder/jig-cli\` and run \`jig-v2 setup opencode\` from it instead of through npx`,
        );
    }
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const opencodeDir =
        ctx.profileDir !== undefined
            ? resolve(ctx.profileDir)
            : (configuredAgentConfigDir(jig, "opencode", options.home) ?? opencodeConfigDir(ctx.env, options.home));
    const pluginFile = join(opencodeDir, "plugins", PLUGIN_FILE_NAME);
    const shimFile = join(opencodeDir, SHIM_FILE_NAME);
    const settingsFile = join(opencodeDir, CONFIG_FILE);
    const configDir = namedConfigDir(ctx, options.home);
    const server = {
        nodePath: options.nodePath,
        gatewayPath: join(options.bundleDir, GATEWAY_BUNDLE),
        ...(configDir === undefined ? {} : { configDir }),
    };
    const entry = jigServerEntry(server);
    const loader = loaderText({
        ...server,
        bundlePath: join(options.bundleDir, PLUGIN_BUNDLE),
        shimPath: shimFile,
        proxyPath: join(options.bundleDir, PROXY_BUNDLE),
    });
    const shim = shimText({ nodePath: options.nodePath, shimBundlePath: join(options.bundleDir, SHIM_BUNDLE) });
    const changes: SetupChange[] = [];
    if (!jig.exists) {
        const data: ChangeData = { type: "jig-config", content: NEW_CONFIG };
        changes.push({ kind: "write", target: jig.configFile, summary: "Create jig.json with the defaults", data });
    }
    if (refuseTheirs(pluginFile) !== loader) {
        changes.push({
            kind: "install",
            target: pluginFile,
            summary: `Install Jig's OpenCode plugin: a loader of ${join(options.bundleDir, PLUGIN_BUNDLE)}`,
            data: { type: "opencode-plugin", content: loader } satisfies ChangeData,
        });
    }
    if (refuseTheirShim(shimFile) !== shim) {
        changes.push({
            kind: "install",
            target: shimFile,
            summary: `Install jig-sh, the shell that runs OpenCode's commands in Jig's OS sandbox (${join(options.bundleDir, SHIM_BUNDLE)})`,
            data: { type: "opencode-shim", content: shim } satisfies ChangeData,
        });
    }
    const { allowGatewayTools } = options;
    if (mergeFile(settingsFile, entry, allowGatewayTools).changed) {
        const allowing = allowGatewayTools ? ", and allow Jig's gateway tools in OpenCode's permissions" : "";
        changes.push({
            kind: "merge",
            target: settingsFile,
            summary: `Add Jig's MCP server (mcp jig) to OpenCode's settings${allowing}`,
            data: { type: "opencode-config", entry, allowGatewayTools } satisfies ChangeData,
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

/** What setup applied here for OpenCode, for `removeSetup`. */
export function readOpenCodeSetupManifest(stateDir: string): SetupManifest | undefined {
    return readList(join(stateDir, LIST_NAME)).agents[OPENCODE_AGENT_NAME];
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
    if (data.type === "opencode-plugin") {
        // Checked again: a plugin of the person's may have appeared since the plan.
        if (refuseTheirs(target) === data.content) return undefined;
        writeWhole(target, data.content);
        return { kind, target, summary, data: { type: "applied-opencode-plugin" } satisfies ChangeData };
    }
    if (data.type === "opencode-shim") {
        if (refuseTheirShim(target) === data.content) return undefined;
        writeWhole(target, data.content);
        // OpenCode runs it as its shell.
        chmodSync(target, 0o755);
        return { kind, target, summary, data: { type: "applied-opencode-shim" } satisfies ChangeData };
    }
    if (data.type !== "opencode-config") throw new Error(`${target}: this is not a change Jig planned`);
    // Merged again with the file as it is now, which may have changed since the plan.
    const merged = mergeFile(target, data.entry, data.allowGatewayTools);
    if (!merged.changed) return undefined;
    writeWhole(target, merged.text);
    const { changed: _changed, text: _text, ...applied } = merged;
    return { kind, target, summary, data: { type: "applied-opencode-config", ...applied } satisfies ChangeData };
}

const union = (a: readonly PermissionRule[], b: readonly PermissionRule[]): PermissionRule[] => [
    ...a,
    ...b.filter((rule) => !a.some((one) => JSON.stringify(one) === JSON.stringify(rule))),
];

/** Two records of merges into the same file as one, which still knows what was the person's before the first. */
function combined(before: OpenCodeApplied, after: OpenCodeApplied): OpenCodeApplied {
    const entry = after.entry ?? before.entry;
    // What the first merge replaced was the person's; what a later one replaced was Jig's own.
    const previous = before.entry === undefined ? after.previous : before.previous;
    return {
        shape: after.entry === undefined ? before.shape : after.shape,
        ...(entry === undefined ? {} : { entry }),
        ...(previous === undefined ? {} : { previous }),
        addedRules: union(before.addedRules, after.addedRules),
        createdFile: before.createdFile === true || after.createdFile === true,
        createdMcp: before.createdMcp === true || after.createdMcp === true,
        createdServers: before.createdServers === true || after.createdServers === true,
        createdPermissions: before.createdPermissions === true || after.createdPermissions === true,
    };
}

/** The changes recorded so far with one more. Doing a change again keeps one record of it. */
function recorded(earlier: readonly SetupChange[], applied: SetupChange): SetupChange[] {
    let data = dataOf(applied);
    const kept = earlier.filter((one) => {
        const before = dataOf(one);
        if (before.type === "manifest") return false;
        if (one.target !== applied.target || before.type !== data.type) return true;
        if (data.type === "applied-opencode-config" && before.type === "applied-opencode-config") {
            data = { type: "applied-opencode-config", ...combined(before, data) };
        }
        return false;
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
        list.agents[OPENCODE_AGENT_NAME] = {
            agent: OPENCODE_AGENT_NAME,
            version: ADAPTER_VERSION,
            appliedAt: now().toISOString(),
            changes: [...recorded(list.agents[OPENCODE_AGENT_NAME]?.changes ?? [], applied), listChange],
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
    if (data.type === "applied-opencode-plugin") {
        // A file that lost the mark is the person's now.
        if (isJigLoader(text)) rmSync(target);
        return;
    }
    if (data.type === "applied-opencode-shim") {
        if (isJigShim(text)) rmSync(target);
        return;
    }
    if (data.type !== "applied-opencode-config") throw new Error(`${target}: this is not a change Jig applied`);
    const result = unmergeOpenCodeConfig(text, data);
    if (result.text === undefined) rmSync(target);
    else if (result.text !== text) writeWhole(target, result.text);
}

function forget(file: string): void {
    const list = readList(file);
    delete list.agents[OPENCODE_AGENT_NAME];
    if (Object.keys(list.agents).length === 0) rmSync(file, { force: true });
    else writeList(file, list);
}

/** Takes out what the manifest lists, newest first, and then the manifest's own entry. What the person changed stays,
 *  and `opencode.jsonc` is never touched. */
export async function removeSetup(manifest: SetupManifest): Promise<void> {
    if (manifest.agent !== OPENCODE_AGENT_NAME) {
        throw new Error(`this manifest is for ${manifest.agent}, not ${OPENCODE_AGENT_NAME}`);
    }
    const lists: string[] = [];
    for (const change of manifest.changes.toReversed()) {
        const data = dataOf(change);
        if (data.type === "manifest") lists.push(change.target);
        else removeOne(change, data);
    }
    for (const file of lists) forget(file);
}
