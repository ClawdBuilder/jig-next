// Setting Jig up for Claude Code and taking it out again. A plan only reads. Applying it writes `jig.json` when there is
// none, merges Jig's entries into Claude Code's user settings, and keeps a list of exactly what it did, which is all
// that removal works from.
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
    configFile,
    configuredAgentConfigDir,
    defaultProtectedPaths,
    loadPolicyConfig,
} from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentDoctorContext, AgentSetupContext, SetupChange, SetupManifest } from "@clawdbuilder/jig-protocol";
import { readTextIfAny, writeWhole } from "./files.ts";
import { buildClaudePlan } from "./plan.ts";
import type { ClaudePlan } from "./plan.ts";
import { claudeCodeProtectedPaths, claudeConfigDir } from "./protected.ts";
import { MARKETPLACE_NAME, PLUGIN_ID } from "./plugin-install.ts";
import { mergeSettings, parseSettings, SettingsError, unmergeSettings } from "./settings.ts";
import type { SettingsRecord } from "./settings.ts";

export const AGENT_NAME = "claude-code";
export const ADAPTER_VERSION = "0.1.0";
const LIST_NAME = "setup-list.json";
const NEW_CONFIG = "{}\n";

type ChangeData =
    | { type: "jig-config"; content: string }
    | { type: "settings"; wants: Record<string, unknown>; overwrite?: string[]; pluginDir?: string }
    | { type: "applied-settings"; record: SettingsRecord }
    | { type: "manifest" };

function dataOf(change: SetupChange): ChangeData {
    const data = change.data as ChangeData | undefined;
    if (typeof data?.type !== "string") throw new Error(`${change.target}: this is not a change Jig planned`);
    return data;
}

export interface Planned {
    jig: LoadedPolicyConfig;
    plan: ClaudePlan;
    /** Claude Code's profile folder this plan targets. */
    configDir: string;
    /** Claude Code's user settings. */
    settingsFile: string;
}

/** The plan for this machine. It protects nothing of one project: the settings it goes into serve them all. */
export function planFor(ctx: AgentDoctorContext & { profileDir?: string }, home: string): Planned {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const claudeDir =
        ctx.profileDir !== undefined
            ? resolve(ctx.profileDir)
            : (configuredAgentConfigDir(jig, "claude-code", home) ?? claudeConfigDir(ctx.env, home));
    const protectedPaths = defaultProtectedPaths({
        home,
        env: ctx.env,
        configDir: ctx.configDir,
        stateDir: ctx.stateDir,
        pass: jig.secrets.pass,
        agentName: "Claude Code",
        extraPaths: claudeCodeProtectedPaths({ configDir: claudeDir, cwd: home, home }),
    });
    const plan = buildClaudePlan({ jig, protectedPaths, home, env: ctx.env, configDir: ctx.configDir });
    return { jig, plan, configDir: claudeDir, settingsFile: join(claudeDir, "settings.json") };
}

/** Never enable a plugin from an unrelated marketplace with the same name. Recheck at apply time. */
function verifyMarketplace(file: string, text: string | undefined, folder: string): void {
    if (folder.split(/[\\/]/).includes("_npx")) {
        throw new SettingsError("Run setup from a permanent installation: npm install -g @clawdbuilder/jig");
    }
    for (const entry of [
        ".claude-plugin/marketplace.json",
        ".claude-plugin/plugin.json",
        "dist/jig-hook.mjs",
        "dist/jig-gateway.mjs",
    ]) {
        if (!existsSync(join(folder, entry))) throw new SettingsError(`Missing ${entry} in ${folder}. Reinstall Jig.`);
    }
    const settings = parseSettings(text);
    const known = parseSettings(readTextIfAny(join(dirname(file), "plugins", "known_marketplaces.json")));
    for (const sources of [known, settings.extraKnownMarketplaces, settings.additionalMarketplaces]) {
        if (sources === undefined) continue;
        if (!sources || typeof sources !== "object" || Array.isArray(sources))
            throw new SettingsError("Invalid Claude Code marketplace settings");
        if (!Object.hasOwn(sources, MARKETPLACE_NAME)) continue;
        const entry = (sources as Record<string, { source?: { source?: string; path?: string } }>)[MARKETPLACE_NAME];
        if (entry?.source?.source !== "directory" || entry.source.path !== folder) {
            throw new SettingsError(
                `The ${MARKETPLACE_NAME} marketplace already points elsewhere. Review it or use a separate Claude Code profile.`,
            );
        }
    }
    const enabled = settings.enabledPlugins;
    if (
        enabled !== undefined &&
        (!enabled ||
            typeof enabled !== "object" ||
            Array.isArray(enabled) ||
            (Object.hasOwn(enabled, PLUGIN_ID) && (enabled as Record<string, unknown>)[PLUGIN_ID] !== true))
    ) {
        throw new SettingsError(
            `Review enabledPlugins for ${PLUGIN_ID} or use a separate Claude Code profile. Jig kept your settings.`,
        );
    }
}

export async function planSetup(
    ctx: AgentSetupContext,
    options: { home: string; allowGatewayTools: boolean; allowedDomains?: readonly string[]; pluginDir?: string },
): Promise<SetupChange[]> {
    const { jig, plan, settingsFile } = planFor(ctx, options.home);
    const changes: SetupChange[] = [];
    if (!jig.exists) {
        const data: ChangeData = { type: "jig-config", content: NEW_CONFIG };
        changes.push({ kind: "write", target: jig.configFile, summary: "Create jig.json with the defaults", data });
    }
    const wants: Record<string, unknown> = structuredClone({ ...plan.wants });
    if (options.allowGatewayTools) {
        wants.permissions = { ...plan.wants.permissions, allow: plan.allow };
    }
    const domains = [
        ...new Set((options.allowedDomains ?? []).map((host) => host.trim().toLowerCase()).filter(Boolean)),
    ];
    if (domains.length > 0) {
        wants.sandbox = { ...plan.wants.sandbox, network: { allowedDomains: domains } };
    }
    const { pluginDir } = options;
    const text = readTextIfAny(settingsFile);
    if (pluginDir !== undefined) {
        verifyMarketplace(settingsFile, text, pluginDir);
        wants.extraKnownMarketplaces = { [MARKETPLACE_NAME]: { source: { source: "directory", path: pluginDir } } };
        wants.enabledPlugins = { [PLUGIN_ID]: true };
    }
    const merged = mergeSettings(text, wants);
    if (merged.changed) {
        const kept = merged.record.conflicts.map(({ path }) => path.join("."));
        const note = kept.length === 0 ? "" : `; yours differ and are kept: ${[...new Set(kept)].join(", ")}`;
        changes.push({
            kind: "merge",
            target: settingsFile,
            summary:
                pluginDir === undefined
                    ? `Add ${merged.record.added.length} sandbox and permission entries${note}`
                    : `Set sandbox and permissions and enable ${PLUGIN_ID} from ${pluginDir}${note}`,
            data: { type: "settings", wants, ...(pluginDir === undefined ? {} : { pluginDir }) } satisfies ChangeData,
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
    let value: Partial<SetupList> | undefined;
    try {
        value = JSON.parse(text) as Partial<SetupList>;
    } catch {
        value = undefined;
    }
    if (value?.version !== 1 || typeof value.agents !== "object") {
        // Writing over it would lose what removal needs.
        throw new Error(`${file} is not a setup list Jig can read; move it aside before setting up again`);
    }
    return value as SetupList;
}

/** What setup applied here for Claude Code, for `removeSetup`. */
export function readSetupManifest(stateDir: string): SetupManifest | undefined {
    return readList(join(stateDir, LIST_NAME)).agents[AGENT_NAME];
}

/** Does one change, and says what to record of it: undefined when there was nothing left to do. */
function applyOne(change: SetupChange): SetupChange | undefined {
    const data = dataOf(change);
    const { target, summary } = change;
    if (data.type === "jig-config") {
        // A file that appeared since the plan is the person's.
        if (readTextIfAny(target) !== undefined) return undefined;
        writeWhole(target, data.content);
        return change;
    }
    if (data.type !== "settings") throw new Error(`${target}: this is not a change Jig planned`);
    // Merged again with the file as it is now, which may have changed since the plan.
    const options = data.overwrite === undefined ? {} : { overwrite: data.overwrite };
    const text = readTextIfAny(target);
    if (data.pluginDir !== undefined) verifyMarketplace(target, text, data.pluginDir);
    const merged = mergeSettings(text, data.wants, options);
    if (!merged.changed) return undefined;
    writeWhole(target, merged.text);
    const applied: ChangeData = { type: "applied-settings", record: merged.record };
    return { kind: "merge", target, summary, data: applied };
}

/** Applies planned changes in order. The list is written after each one, so a failure leaves what was done on it. */
export async function applySetup(changes: readonly SetupChange[], now: () => Date): Promise<void> {
    const listChange = changes.find((change) => dataOf(change).type === "manifest");
    // Read before anything is written: a list that cannot be read stops setup while nothing has changed.
    const list = listChange === undefined ? undefined : readList(listChange.target);
    for (const change of changes) {
        if (change === listChange) continue;
        const applied = applyOne(change);
        if (applied === undefined || listChange === undefined || list === undefined) continue;
        const earlier = list.agents[AGENT_NAME]?.changes.filter((one) => dataOf(one).type !== "manifest") ?? [];
        list.agents[AGENT_NAME] = {
            agent: AGENT_NAME,
            version: ADAPTER_VERSION,
            appliedAt: now().toISOString(),
            changes: [...earlier, applied, listChange],
        };
        writeWhole(listChange.target, `${JSON.stringify(list, null, 2)}\n`);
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
    if (data.type !== "applied-settings") throw new Error(`${target}: this is not a change Jig applied`);
    const result = unmergeSettings(text, data.record);
    if (result.text === undefined) rmSync(target);
    else if (result.text !== text) writeWhole(target, result.text);
}

function forget(file: string): void {
    const list = readList(file);
    delete list.agents[AGENT_NAME];
    if (Object.keys(list.agents).length === 0) rmSync(file, { force: true });
    else writeWhole(file, `${JSON.stringify(list, null, 2)}\n`);
}

/** Takes out what the manifest lists, newest first, and then the manifest's own entry. What the person changed stays. */
export async function removeSetup(manifest: SetupManifest): Promise<void> {
    if (manifest.agent !== AGENT_NAME) throw new Error(`this manifest is for ${manifest.agent}, not ${AGENT_NAME}`);
    const lists: string[] = [];
    for (const change of manifest.changes.toReversed()) {
        const data = dataOf(change);
        if (data.type === "manifest") lists.push(change.target);
        else removeOne(change, data);
    }
    for (const file of lists) forget(file);
}
