// Setting Jig up for Pi and taking it out again. A plan only reads. Applying it writes `jig.json` when there is none,
// adds Jig to the packages in Pi's user settings, and keeps a list of exactly what it did, which is all that removal
// works from. The list is the one every Jig adapter writes, with one entry for each agent.
import { existsSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { configFile, configuredAgentConfigDir, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentSetupContext, SetupChange, SetupManifest } from "@clawdbuilder/jig-protocol";
import { readTextIfAny, writeWhole } from "./files.ts";
import { PI_AGENT_NAME } from "./install.ts";
import { piAgentDir } from "./paths.ts";
import {
    hasRegistryJigSource,
    listedLegacyJigSource,
    mergePiSettings,
    PiSettingsError,
    unmergePiSettings,
} from "./settings.ts";
import type { PiCreated, PiLocation, PiSettingsMerge } from "./settings.ts";

const ADAPTER_VERSION = "0.1.0";
const LIST_NAME = "setup-list.json";
const NEW_CONFIG = "{}\n";

type ChangeData =
    | { type: "jig-config"; content: string }
    | { type: "pi-settings"; packageSpec: string; location: PiLocation }
    | ({ type: "applied-pi-settings"; addedSpec: string } & PiCreated)
    | { type: "manifest" };

function dataOf(change: SetupChange): ChangeData {
    const data = change.data as ChangeData | undefined;
    if (typeof data?.type !== "string") throw new Error(`${change.target}: this is not a change Jig planned`);
    return data;
}

/** `mergePiSettings` on a file, with its name on what goes wrong. */
function mergeFile(file: string, packageSpec: string, location: PiLocation): PiSettingsMerge {
    try {
        const text = readTextIfAny(file);
        if (!isAbsolute(packageSpec)) throw new PiSettingsError("Pi setup requires an absolute local extension folder");
        if (packageSpec.split(/[\\/]/).includes("_npx"))
            throw new PiSettingsError("Run setup from a permanent installation: npm install -g @clawdbuilder/jig");
        if (listedLegacyJigSource(text, location) !== undefined || hasRegistryJigSource(text))
            throw new PiSettingsError(
                "Remove the conflicting Jig entry from Pi's packages or use a separate profile before setup",
            );
        if (!existsSync(join(packageSpec, "package.json")))
            throw new PiSettingsError("Jig's Pi extension is missing. Reinstall Jig.");
        return mergePiSettings(text, packageSpec, location);
    } catch (error) {
        if (!(error instanceof PiSettingsError)) throw error;
        throw new PiSettingsError(`${file}: ${error.message}`);
    }
}

export async function planSetup(
    ctx: AgentSetupContext,
    options: { home: string; packageSpec: string },
): Promise<SetupChange[]> {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const piDir =
        ctx.profileDir !== undefined
            ? resolve(ctx.profileDir)
            : (configuredAgentConfigDir(jig, "pi", options.home) ?? piAgentDir(ctx.env, options.home));
    const location: PiLocation = { piDir, home: options.home };
    const settingsFile = join(location.piDir, "settings.json");
    const { packageSpec } = options;
    const changes: SetupChange[] = [];
    if (!jig.exists) {
        const data: ChangeData = { type: "jig-config", content: NEW_CONFIG };
        changes.push({ kind: "write", target: jig.configFile, summary: "Create jig.json with the defaults", data });
    }
    if (mergeFile(settingsFile, packageSpec, location).changed) {
        changes.push({
            kind: "merge",
            target: settingsFile,
            summary: `Add ${packageSpec} to Pi's packages`,
            data: { type: "pi-settings", packageSpec, location } satisfies ChangeData,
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

/** What setup applied here for Pi, for `removeSetup`. */
export function readPiSetupManifest(stateDir: string): SetupManifest | undefined {
    return readList(join(stateDir, LIST_NAME)).agents[PI_AGENT_NAME];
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
    if (data.type !== "pi-settings") throw new Error(`${target}: this is not a change Jig planned`);
    // Merged again with the file as it is now, which may have changed since the plan.
    const merged = mergeFile(target, data.packageSpec, data.location);
    if (merged.addedSpec === undefined) return undefined;
    writeWhole(target, merged.text);
    const { addedSpec, createdFile, createdList } = merged;
    const record: ChangeData = { type: "applied-pi-settings", addedSpec, createdFile, createdList };
    return { kind: "merge", target, summary, data: record };
}

const isSame = (a: ChangeData, b: ChangeData): boolean =>
    a.type === b.type && (a.type !== "applied-pi-settings" || a.addedSpec === (b as { addedSpec?: string }).addedSpec);

/** The changes recorded so far with one more. Doing a change again keeps one record of it, which still knows what Jig
 *  made the first time. */
function recorded(earlier: readonly SetupChange[], applied: SetupChange): SetupChange[] {
    let data = dataOf(applied);
    const kept = earlier.filter((one) => {
        const before = dataOf(one);
        if (before.type === "manifest") return false;
        if (one.target !== applied.target || !isSame(before, data)) return true;
        if (data.type === "applied-pi-settings" && before.type === "applied-pi-settings") {
            const createdFile = before.createdFile === true || data.createdFile === true;
            const createdList = before.createdList === true || data.createdList === true;
            data = { ...data, createdFile, createdList };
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
        list.agents[PI_AGENT_NAME] = {
            agent: PI_AGENT_NAME,
            version: ADAPTER_VERSION,
            appliedAt: now().toISOString(),
            changes: [...recorded(list.agents[PI_AGENT_NAME]?.changes ?? [], applied), listChange],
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
    if (data.type !== "applied-pi-settings") throw new Error(`${target}: this is not a change Jig applied`);
    const result = unmergePiSettings(text, data.addedSpec, data);
    if (result.text === undefined) rmSync(target);
    else if (result.text !== text) writeWhole(target, result.text);
}

function forget(file: string): void {
    const list = readList(file);
    delete list.agents[PI_AGENT_NAME];
    if (Object.keys(list.agents).length === 0) rmSync(file, { force: true });
    else writeList(file, list);
}

/** Takes out what the manifest lists, newest first, and then the manifest's own entry. What the person changed stays. */
export async function removeSetup(manifest: SetupManifest): Promise<void> {
    if (manifest.agent !== PI_AGENT_NAME) {
        throw new Error(`this manifest is for ${manifest.agent}, not ${PI_AGENT_NAME}`);
    }
    const lists: string[] = [];
    for (const change of manifest.changes.toReversed()) {
        const data = dataOf(change);
        if (data.type === "manifest") lists.push(change.target);
        else removeOne(change, data);
    }
    for (const file of lists) forget(file);
}
