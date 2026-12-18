// `jig skills sync`: copies skills, with the overlays for the connectors in use, into each agent's skills folder. What to
// copy: the skills of Jig's built-in connectors, then the `skills` section of `jig.json` and the files it extends, then
// the flags:
//   { "sources": [{ "name", "path" } or { "name", "builtIn" }], "overlays": [{ "skill", "displayName", "path" }],
//     "builtIns": false or { "<built-in>": true or false } }
// The lists add up. A later source of the same name wins: extended files, then your own, then the flags. A source with a
// built-in's name, or one that names it with `builtIn`, takes the built-in's place. A built-in skill that nobody named
// never fails a sync: where an agent's folder holds a skill of the person's by that name, it is left out with a warning.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { SkillOverlay, SkillSource } from "@clawdbuilder/jig-protocol";
import { adapterNamed, adapterNames, detectAll } from "../adapters.ts";
import type { RegisteredAdapter } from "../adapters.ts";
import { booleanFlag, listFlag, nearest, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import { BUILT_INS, builtInList, builtInNamed, builtInSkillDir } from "../built-ins.ts";
import type { BuiltInConnector, BuiltInName } from "../built-ins.ts";
import { expandHome } from "../context.ts";
import type { CliContext } from "../context.ts";
import { messageOf, UsageError } from "../errors.ts";
import { count, say, warn, writeJson } from "../output.ts";
import { isRecord, sectionParts } from "../settings.ts";

/** A source as it is written: a folder or file, or a built-in skill by name. */
type Written = { name: string; path: string } | { name: string; builtIn: BuiltInName };

/** One file's say, or the extended files' together, or the flags'. */
interface Part {
    sources: Written[];
    overlays: SkillOverlay[];
    builtIns: Map<BuiltInName, boolean>;
}

/** A skill to copy, and whether it is a built-in one that nobody named. */
export interface SkillInEffect extends SkillSource {
    readonly origin: "built-in" | "configured";
    /** The built-in skill a configured source names with `builtIn`. */
    readonly builtIn?: BuiltInName;
}

const OVERLAY_KEYS = ["skill", "displayName", "path"] as const;
const SKILLS_KEYS = new Set(["sources", "overlays", "builtIns"]);

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function overlaysOf(raw: unknown, problems: string[]): SkillOverlay[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
        problems.push("skills.overlays: must be a list");
        return [];
    }
    return raw.flatMap((entry: unknown, index) => {
        const fine =
            isRecord(entry) &&
            Object.keys(entry).length === OVERLAY_KEYS.length &&
            OVERLAY_KEYS.every((key) => isText(entry[key]));
        if (fine) return [entry as unknown as SkillOverlay];
        problems.push(
            `skills.overlays[${index}]: must be an object with ${OVERLAY_KEYS.join(", ")}, each as text, and nothing else`,
        );
        return [];
    });
}

function sourcesOf(raw: unknown, problems: string[]): Written[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
        problems.push("skills.sources: must be a list");
        return [];
    }
    return raw.flatMap((entry: unknown, index): Written[] => {
        const at = `skills.sources[${index}]`;
        if (
            !isRecord(entry) ||
            Object.keys(entry).length !== 2 ||
            !isText(entry.name) ||
            !(isText(entry.path) || isText(entry.builtIn))
        ) {
            problems.push(
                `${at}: must be an object with name and either path or builtIn, each as text, and nothing else`,
            );
            return [];
        }
        if (isText(entry.path)) return [{ name: entry.name, path: entry.path }];
        const builtIn = builtInNamed(entry.builtIn as string);
        if (builtIn === undefined) {
            problems.push(`${at}.builtIn: not a built-in skill; they are ${builtInList()}`);
            return [];
        }
        return [{ name: entry.name, builtIn: builtIn.name }];
    });
}

/** `false` turns every built-in skill off; an object turns each one it names on or off. */
function builtInsOf(raw: unknown, problems: string[]): Map<BuiltInName, boolean> {
    const toggles = new Map<BuiltInName, boolean>();
    if (raw === undefined || raw === null) return toggles;
    if (raw === false) {
        for (const one of BUILT_INS) toggles.set(one.name, false);
        return toggles;
    }
    if (!isRecord(raw)) {
        problems.push("skills.builtIns: must be false or an object of built-in skill names, each true or false");
        return toggles;
    }
    for (const [key, value] of Object.entries(raw)) {
        const builtIn = builtInNamed(key);
        if (builtIn === undefined)
            problems.push(`skills.builtIns.${key}: not a built-in skill; they are ${builtInList()}`);
        else if (typeof value !== "boolean") problems.push(`skills.builtIns.${key}: must be true or false`);
        else toggles.set(builtIn.name, value);
    }
    return toggles;
}

function readPart(raw: unknown, problems: string[]): Part {
    const none: Part = { sources: [], overlays: [], builtIns: new Map() };
    if (raw === undefined || raw === null) return none;
    if (!isRecord(raw)) {
        problems.push("skills: must be an object with sources, overlays and builtIns");
        return none;
    }
    if (Object.keys(raw).some((key) => !SKILLS_KEYS.has(key))) {
        problems.push("skills: has an unknown key; the keys are sources, overlays and builtIns");
    }
    return {
        sources: sourcesOf(raw.sources, problems),
        overlays: overlaysOf(raw.overlays, problems),
        builtIns: builtInsOf(raw.builtIns, problems),
    };
}

/** A path in the settings is relative to the folder of `jig.json`, wherever the command is run. */
function settingsParts(ctx: CliContext, jig: LoadedPolicyConfig, problems: string[]): Part[] {
    const { defaults, own } = sectionParts(jig, "skills");
    const located = (where: string) => path.resolve(ctx.configDir, expandHome(where, ctx.home));
    return [defaults, own].map((raw) => {
        const part = readPart(raw, problems);
        return {
            sources: part.sources.map((source) =>
                "path" in source ? { ...source, path: located(source.path) } : source,
            ),
            overlays: part.overlays.map((overlay) => ({ ...overlay, path: located(overlay.path) })),
            builtIns: part.builtIns,
        };
    });
}

/** `left=right`, split at the first "=". */
function pair(text: string): [string, string] | undefined {
    const equals = text.indexOf("=");
    return equals > 0 && equals < text.length - 1 ? [text.slice(0, equals), text.slice(equals + 1)] : undefined;
}

/** A path in a flag is relative to the folder the command is run in, as the shell's are. */
function flagPart(ctx: CliContext, args: ParsedArgs): Part {
    const located = (where: string) => path.resolve(ctx.cwd, expandHome(where, ctx.home));
    const sources = listFlag(args, "source").map((text) => {
        const [name, where] = pair(text) ?? [];
        if (name === undefined || where === undefined) throw new UsageError("--source is written name=dir");
        return { name, path: located(where) };
    });
    const overlays = listFlag(args, "overlay").map((text) => {
        const [left, where] = pair(text) ?? [];
        const [, skill, displayName] = /^([^:]+):(.+)$/.exec(left ?? "") ?? [];
        if (where === undefined || skill === undefined || displayName === undefined) {
            throw new UsageError("--overlay is written skill:displayName=file");
        }
        return { skill, displayName, path: located(where) };
    });
    return { sources, overlays, builtIns: new Map() };
}

/** Whether a section is in effect, matching `packages/runtime/src/section-defaults.ts`: a top-level `null` in your file
 *  leaves an extended file's section in place, so the skill stays on whenever the tool does. */
function sectionIsThere(jig: LoadedPolicyConfig, name: string): boolean {
    const { defaults, own } = sectionParts(jig, name);
    return (own !== undefined && own !== null) || (defaults !== undefined && defaults !== null);
}

interface Plan {
    /** What `jig.json`, the files it extends and the flags name. */
    explicit: SkillInEffect[];
    /** The built-in skills that are on and that no source has taken the place of. */
    implicit: SkillInEffect[];
    overlays: SkillOverlay[];
    /** Built-in skills that are on but are not installed. */
    missing: string[];
    /** The built-in skills that are off, and what would turn each on. */
    off: Map<BuiltInName, string>;
}

function planOf(ctx: CliContext, jig: LoadedPolicyConfig, parts: readonly Part[], problems: string[]): Plan {
    const named = new Map(parts.flatMap((part) => part.sources).map((source) => [source.name, source]));
    const explicit = [...named.values()].flatMap((source): SkillInEffect[] => {
        if ("path" in source) return [{ name: source.name, path: source.path, origin: "configured" }];
        const found = builtInSkillDir(builtInNamed(source.builtIn) as BuiltInConnector, ctx.resolvePackageFile);
        if ("problem" in found) {
            problems.push(`skills.sources ${source.name}: ${found.problem}`);
            return [];
        }
        return [{ name: source.name, path: found.dir, origin: "configured", builtIn: source.builtIn }];
    });
    const toggles = new Map(parts.flatMap((part) => [...part.builtIns]));
    const taken = new Set(
        [...named.values()].flatMap((source) => ("path" in source ? [source.name] : [source.name, source.builtIn])),
    );
    const missing: string[] = [];
    const off = new Map<BuiltInName, string>();
    const implicit = BUILT_INS.flatMap((connector): SkillInEffect[] => {
        const { name, skillOnBy } = connector;
        const on = toggles.get(name) ?? (skillOnBy === true || sectionIsThere(jig, skillOnBy.section));
        if (!on) {
            const section =
                skillOnBy === true || toggles.has(name) ? "" : `add a "${skillOnBy.section}" section to jig.json or `;
            off.set(name, `${section}set skills.builtIns.${name} to true`);
            return [];
        }
        if (taken.has(name)) return [];
        const found = builtInSkillDir(connector, ctx.resolvePackageFile);
        if ("problem" in found) {
            missing.push(found.problem);
            return [];
        }
        return [{ name, path: found.dir, origin: "built-in" }];
    });
    const overlays = new Map(
        parts
            .flatMap((part) => part.overlays)
            .map((overlay) => [JSON.stringify([overlay.skill, overlay.displayName]), overlay]),
    );
    return { explicit, implicit, overlays: [...overlays.values()], missing, off };
}

/** The skills that sync would copy, from `jig.json` and what it extends, and the problems in how they are written. For `ui`. */
export function skillsInEffect(
    ctx: CliContext,
    jig: LoadedPolicyConfig,
): { sources: SkillInEffect[]; overlays: SkillOverlay[]; problems: string[] } {
    const problems: string[] = [];
    const plan = planOf(ctx, jig, settingsParts(ctx, jig, problems), problems);
    return {
        sources: [...plan.implicit, ...plan.explicit],
        overlays: plan.overlays,
        problems: [...problems, ...plan.missing],
    };
}

/** The `name:` in the frontmatter of a skill's file or folder, if it can be read. */
function frontmatterName(where: string): string | undefined {
    try {
        const file = statSync(where).isDirectory() ? path.join(where, "SKILL.md") : where;
        const block = /^\u{feff}?---\r?\n([\s\S]*?)\r?\n---/u.exec(readFileSync(file, "utf8"))?.[1] ?? "";
        return /^name:[ \t]*["']?([^"'\r\n]*?)["']?[ \t]*$/m.exec(block)?.[1];
    } catch {
        return undefined;
    }
}

/** A source copied from a built-in skill's folder, synced beside the built-in itself: two skills that say the same. */
function copiesOfBuiltIns(plan: Plan): string[] {
    const implicit = new Set(plan.implicit.map((source) => source.name));
    return plan.explicit.flatMap((source) => {
        const copied = source.builtIn === undefined ? frontmatterName(source.path) : undefined;
        if (copied === undefined || copied === source.name || !implicit.has(copied)) return [];
        return [
            `skills.sources ${source.name} looks like a copy of the built-in ${copied} skill, which is synced too: write { "name": "${source.name}", "builtIn": "${copied}" } instead of a path, or set skills.builtIns.${copied} to false`,
        ];
    });
}

interface Synced {
    agent: string;
    ok: boolean;
    error?: string;
    /** Built-in skills left out of this agent, with why. */
    skipped?: { name: string; error: string }[];
}

const bare = ({ name, path: where }: SkillInEffect): SkillSource => ({ name, path: where });

/** The named skills all or nothing, as before; then each built-in one on its own, which may be left out. */
async function syncOne(
    { adapter, syncSkillsAllAtOnce }: RegisteredAdapter,
    plan: Plan,
    overlays: readonly SkillOverlay[],
): Promise<Synced> {
    if (syncSkillsAllAtOnce === true) {
        const all = [...plan.explicit, ...plan.implicit].map(bare);
        try {
            if (all.length > 0) await adapter.syncSkills(all, overlays);
            return { agent: adapter.name, ok: true };
        } catch (error) {
            return { agent: adapter.name, ok: false, error: messageOf(error) };
        }
    }
    if (plan.explicit.length > 0) {
        try {
            await adapter.syncSkills(plan.explicit.map(bare), overlays);
        } catch (error) {
            return { agent: adapter.name, ok: false, error: messageOf(error) };
        }
    }
    const skipped: { name: string; error: string }[] = [];
    for (const source of plan.implicit) {
        try {
            await adapter.syncSkills([bare(source)], overlays);
        } catch (error) {
            skipped.push({ name: source.name, error: messageOf(error) });
        }
    }
    return { agent: adapter.name, ok: true, ...(skipped.length === 0 ? {} : { skipped }) };
}

async function detected(ctx: CliContext): Promise<RegisteredAdapter[]> {
    const found = await detectAll(ctx.adapters, ctx.env);
    return found.filter((each) => each.installation !== undefined).map((each) => each.registered);
}

function print(
    ctx: CliContext,
    sources: readonly SkillInEffect[],
    overlays: readonly SkillOverlay[],
    results: readonly Synced[],
): void {
    for (const { agent, ok, skipped = [] } of results) {
        if (!ok) continue;
        const left = new Set(skipped.map((one) => one.name));
        const written = sources.filter((source) => !left.has(source.name));
        const applied = overlays.filter((overlay) => !left.has(overlay.skill));
        say(
            ctx.io,
            `Synced ${count(written.length, "skill")} with ${count(applied.length, "overlay")} into ${agent}:`,
            "title",
        );
        for (const { name, path: where, origin } of written) {
            say(ctx.io, `  skill    ${name}  from ${where}${origin === "built-in" ? "  (built-in)" : ""}`);
        }
        for (const { skill, displayName, path: where } of applied) {
            say(ctx.io, `  overlay  ${skill} (${displayName})  from ${where}`);
        }
    }
}

function warnResults(ctx: CliContext, results: readonly Synced[]): void {
    for (const { agent, ok, error, skipped = [] } of results) {
        if (!ok) warn(ctx.io, `jig: skills were not synced into ${agent}: ${error}`);
        for (const one of skipped) {
            warn(
                ctx.io,
                `warning: the built-in skill ${one.name} was not synced into ${agent}: ${one.error}; or set skills.builtIns.${one.name} to false`,
            );
        }
    }
}

export async function skillsCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [action] = args.positionals;
    if (action !== "sync") {
        const hint = action !== undefined && nearest(action, ["sync"]) === "sync" ? '. Did you mean "sync"?' : "";
        throw new UsageError(`the skills command is \`jig-v2 skills sync\`${hint}`);
    }
    const name = stringFlag(args, "agent");
    const named = name === undefined ? undefined : adapterNamed(ctx.adapters, name);
    const flags = flagPart(ctx, args);
    const jig = loadPolicyConfig({ file: ctx.configFile.file });
    const problems = jig.problems.map(describeProblem);
    const plan = planOf(ctx, jig, [...settingsParts(ctx, jig, problems), flags], problems);
    if (problems.length > 0) {
        for (const problem of problems) warn(ctx.io, `jig: ${problem}`);
        warn(ctx.io, "jig: nothing was synced while the settings have a problem. Run `jig-v2 doctor`.");
        return 1;
    }
    for (const problem of plan.missing) warn(ctx.io, `warning: ${problem}; it is left out`);
    const sources = [...plan.implicit, ...plan.explicit];
    const wanted = new Set(sources.map((source) => source.name));
    for (const { skill } of plan.overlays.filter((overlay) => !wanted.has(overlay.skill))) {
        const off = plan.off.get(skill as BuiltInName);
        warn(
            ctx.io,
            off === undefined
                ? `warning: an overlay is for the skill ${skill}, which has no source; it is left out`
                : `warning: an overlay is for ${skill}, a built-in skill that is off; it is left out. To have it, ${off}`,
        );
    }
    for (const copy of copiesOfBuiltIns(plan)) warn(ctx.io, `warning: ${copy}`);
    const overlays = plan.overlays.filter((overlay) => wanted.has(overlay.skill));
    const json = booleanFlag(args, "json");
    const report = (ok: boolean, agents: readonly Synced[]) =>
        writeJson(ctx.io, {
            schema: 1,
            ok,
            agents,
            sources: sources.map(({ name: skill, path: where, origin, builtIn }) => ({
                name: skill,
                path: where,
                origin,
                ...(builtIn === undefined ? {} : { builtIn }),
            })),
            overlays,
        });
    if (sources.length === 0) {
        if (json) report(true, []);
        else {
            say(
                ctx.io,
                'No skills to sync: the built-in skills are off and jig.json names none. Add "skills.sources" to jig.json, or pass --source name=dir.',
            );
        }
        return 0;
    }
    const targets = named === undefined ? await detected(ctx) : [named];
    if (targets.length === 0) {
        if (plan.explicit.length > 0) {
            throw new UsageError(
                `no supported agent was detected; name one with --agent: ${adapterNames(ctx.adapters)}`,
            );
        }
        if (json) report(true, []);
        else say(ctx.io, "No supported agent was detected; the built-in skills were not synced.");
        return 0;
    }
    const results: Synced[] = [];
    // One after another: two agents may share a folder.
    for (const target of targets) results.push(await syncOne(target, plan, overlays));
    const ok = results.every((result) => result.ok);
    warnResults(ctx, results);
    if (json) report(ok, results);
    else print(ctx, sources, overlays, results);
    return ok ? 0 : 1;
}
