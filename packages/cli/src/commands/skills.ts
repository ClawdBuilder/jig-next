// `jig skills sync`: copies skills, with the overlays for the connectors in use, into each agent's skills folder. What to
// copy comes from the `skills` section of `jig.json` and the files it extends, and from flags:
//   { "sources": [{ "name", "path" }], "overlays": [{ "skill", "displayName", "path" }] }
// The lists of all of them add up. A later source of the same name wins: extended files, then your own, then the flags.
import { resolve } from "node:path";
import { describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { SkillOverlay, SkillSource } from "@clawdbuilder/jig-protocol";
import { adapterNamed, adapterNames, detectAll } from "../adapters.ts";
import type { RegisteredAdapter } from "../adapters.ts";
import { booleanFlag, listFlag, nearest, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import { expandHome } from "../context.ts";
import type { CliContext } from "../context.ts";
import { messageOf, UsageError } from "../errors.ts";
import { count, say, warn, writeJson } from "../output.ts";
import { isRecord, sectionParts } from "../settings.ts";

interface Skills {
    sources: SkillSource[];
    overlays: SkillOverlay[];
}

const SOURCE_KEYS = ["name", "path"] as const;
const OVERLAY_KEYS = ["skill", "displayName", "path"] as const;

function entriesOf<K extends string>(
    raw: unknown,
    at: string,
    keys: readonly K[],
    problems: string[],
): Record<K, string>[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
        problems.push(`${at}: must be a list`);
        return [];
    }
    return raw.flatMap((entry: unknown, index) => {
        const fine =
            isRecord(entry) &&
            Object.keys(entry).length === keys.length &&
            keys.every((key) => typeof entry[key] === "string" && entry[key] !== "");
        if (fine) return [entry as Record<K, string>];
        problems.push(`${at}[${index}]: must be an object with ${keys.join(", ")}, each as text, and nothing else`);
        return [];
    });
}

/** One file's say, or the extended files' together. */
function readPart(raw: unknown, problems: string[]): Skills {
    if (raw === undefined || raw === null) return { sources: [], overlays: [] };
    if (!isRecord(raw)) {
        problems.push("skills: must be an object with sources and overlays");
        return { sources: [], overlays: [] };
    }
    if (Object.keys(raw).some((key) => key !== "sources" && key !== "overlays")) {
        problems.push("skills: has an unknown key; the keys are sources and overlays");
    }
    return {
        sources: entriesOf(raw.sources, "skills.sources", SOURCE_KEYS, problems),
        overlays: entriesOf(raw.overlays, "skills.overlays", OVERLAY_KEYS, problems),
    };
}

/** A path in the settings is relative to the folder of `jig.json`, wherever the command is run. */
function settingsSkills(ctx: CliContext, jig: LoadedPolicyConfig, problems: string[]): Skills[] {
    const { defaults, own } = sectionParts(jig, "skills");
    const located = <T extends { path: string }>(entry: T): T => ({
        ...entry,
        path: resolve(ctx.configDir, expandHome(entry.path, ctx.home)),
    });
    return [defaults, own].map((raw) => {
        const part = readPart(raw, problems);
        return { sources: part.sources.map(located), overlays: part.overlays.map(located) };
    });
}

/** `left=right`, split at the first "=". */
function pair(text: string): [string, string] | undefined {
    const equals = text.indexOf("=");
    return equals > 0 && equals < text.length - 1 ? [text.slice(0, equals), text.slice(equals + 1)] : undefined;
}

/** A path in a flag is relative to the folder the command is run in, as the shell's are. */
function flagSkills(ctx: CliContext, args: ParsedArgs): Skills {
    const located = (path: string) => resolve(ctx.cwd, expandHome(path, ctx.home));
    const sources = listFlag(args, "source").map((text) => {
        const [name, path] = pair(text) ?? [];
        if (name === undefined || path === undefined) throw new UsageError("--source is written name=dir");
        return { name, path: located(path) };
    });
    const overlays = listFlag(args, "overlay").map((text) => {
        const [left, path] = pair(text) ?? [];
        const [, skill, displayName] = /^([^:]+):(.+)$/.exec(left ?? "") ?? [];
        if (path === undefined || skill === undefined || displayName === undefined) {
            throw new UsageError("--overlay is written skill:displayName=file");
        }
        return { skill, displayName, path: located(path) };
    });
    return { sources, overlays };
}

function together(parts: readonly Skills[]): Skills {
    const sources = new Map(parts.flatMap((part) => part.sources).map((source) => [source.name, source]));
    const overlays = new Map(
        parts
            .flatMap((part) => part.overlays)
            .map((overlay) => [JSON.stringify([overlay.skill, overlay.displayName]), overlay]),
    );
    return { sources: [...sources.values()], overlays: [...overlays.values()] };
}

/** The skills that `jig.json` and what it extends name, and the problems in how they are written. For `ui`. */
export function configuredSkills(ctx: CliContext, jig: LoadedPolicyConfig): Skills & { problems: string[] } {
    const problems: string[] = [];
    return { ...together(settingsSkills(ctx, jig, problems)), problems };
}

interface Synced {
    agent: string;
    ok: boolean;
    error?: string;
}

async function syncOne({ adapter }: RegisteredAdapter, skills: Skills): Promise<Synced> {
    try {
        await adapter.syncSkills(skills.sources, skills.overlays);
        return { agent: adapter.name, ok: true };
    } catch (error) {
        return { agent: adapter.name, ok: false, error: messageOf(error) };
    }
}

async function targetsOf(ctx: CliContext, named: RegisteredAdapter | undefined): Promise<RegisteredAdapter[]> {
    if (named !== undefined) return [named];
    const found = (await detectAll(ctx.adapters, ctx.env)).filter((each) => each.installation !== undefined);
    if (found.length === 0) {
        throw new UsageError(`no supported agent was detected; name one with --agent: ${adapterNames(ctx.adapters)}`);
    }
    return found.map((each) => each.registered);
}

function print(ctx: CliContext, skills: Skills, results: readonly Synced[]): void {
    for (const { agent, ok, error } of results) {
        if (!ok) {
            warn(ctx.io, `jig: skills were not synced into ${agent}: ${error}`);
            continue;
        }
        const overlays = count(skills.overlays.length, "overlay");
        say(ctx.io, `Synced ${count(skills.sources.length, "skill")} with ${overlays} into ${agent}:`);
        for (const { name, path } of skills.sources) say(ctx.io, `  skill    ${name}  from ${path}`);
        for (const { skill, displayName, path } of skills.overlays) {
            say(ctx.io, `  overlay  ${skill} (${displayName})  from ${path}`);
        }
    }
}

export async function skillsCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [action] = args.positionals;
    if (action !== "sync") {
        const hint = action !== undefined && nearest(action, ["sync"]) === "sync" ? '. Did you mean "sync"?' : "";
        throw new UsageError(`the skills command is \`jig skills sync\`${hint}`);
    }
    const name = stringFlag(args, "agent");
    const named = name === undefined ? undefined : adapterNamed(ctx.adapters, name);
    const flags = flagSkills(ctx, args);
    const jig = loadPolicyConfig({ file: ctx.configFile.file });
    const problems = jig.problems.map(describeProblem);
    const fromSettings = settingsSkills(ctx, jig, problems);
    if (problems.length > 0) {
        for (const problem of problems) warn(ctx.io, `jig: ${problem}`);
        warn(ctx.io, "jig: nothing was synced while the settings have a problem. Run `jig doctor`.");
        return 1;
    }
    const all = together([...fromSettings, flags]);
    const wanted = new Set(all.sources.map((source) => source.name));
    for (const { skill } of all.overlays.filter((overlay) => !wanted.has(overlay.skill))) {
        warn(ctx.io, `warning: an overlay is for the skill ${skill}, which has no source; it is left out`);
    }
    const skills = { sources: all.sources, overlays: all.overlays.filter((overlay) => wanted.has(overlay.skill)) };
    const targets = skills.sources.length === 0 ? [] : await targetsOf(ctx, named);
    const results: Synced[] = [];
    // One after another: two agents may share a folder.
    for (const target of targets) results.push(await syncOne(target, skills));
    const ok = results.every((result) => result.ok);
    if (booleanFlag(args, "json")) writeJson(ctx.io, { schema: 1, ok, agents: results, ...skills });
    else if (skills.sources.length === 0) {
        say(ctx.io, 'No skills to sync: add "skills.sources" to jig.json, or pass --source name=dir.');
    } else print(ctx, skills, results);
    return ok ? 0 : 1;
}
