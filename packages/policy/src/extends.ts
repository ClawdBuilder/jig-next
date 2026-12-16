// A company's policy as files: `jig.json` may say `"extends"`, one path or a list, and each file may extend others. This is
// the declarative half of the company seam: it runs no code.
//
// What a layer can do depends on what the setting is:
//   - Some policy only gets tighter. Production stays production and a mask stays on; protected paths and mask fields add
//     up, and nothing removes one; no rule lowers the floor.
//   - Rules and classification rules are first match wins, with your own file's first. So yours can override an extended
//     one in either direction, above the floor, as `jig.json` does over a company plugin.
//   - Defaults are yours to change: secret backends, commands and `pass`, and every other section.
// Among the files you extend, a later one in a list comes before an earlier one, and a file before the files it extends.
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ClassifyRule, EnvironmentConfig, Rule } from "@clawdbuilder/jig-protocol";
import {
    floorViolation,
    parseClassifyRules,
    parseEnvironments,
    parseMaskFields,
    parseProtectedPaths,
    parseRules,
    parseSecrets,
    printable,
} from "./config-parse.ts";
import type { Fail, Listed, PassSettings, PathLists, SecretSettings } from "./config-parse.ts";
import { buildEnvironments } from "./environments.ts";
import type { Environments, PolicyProblem } from "./environments.ts";
import { checkAgentsSection } from "./agents-config.ts";
import { lockProblems, parseLocks } from "./locks.ts";
import { mergeSandbox, parseSandbox } from "./sandbox-config.ts";
import type { SandboxLayer, SandboxPolicyConfig } from "./sandbox-config.ts";
import { errorMessage, isObject } from "./values.ts";

/** What one file may hold for the policy engine. Any other top-level key is a section, such as a connector's. */
export interface PolicyFileConfig {
    environments?: Record<string, EnvironmentConfig>;
    rules?: Rule[];
    classify?: ClassifyRule[];
    protectedPaths?: Partial<PathLists>;
    maskFields?: string[];
    secrets?: SecretSettings;
    sections?: Record<string, unknown>;
    /** Sections, or paths inside one, that the person's own file may not set. Only an extended (company) file says it. */
    locks?: string[];
    /** What jig-sandbox locks around the shell: merged only tighter (sandbox-config.ts). */
    sandbox?: unknown;
    /** Paths of files to build on: absolute, `~/...`, or relative to the file that says so. */
    extends?: string | string[];
}

/** What code adds to a configuration, such as a connector. It is checked like an extended file and is weaker than every
 *  file: it can turn a secret backend on, but never off, and its `extends` and sections are not read. */
export interface PolicyAddition {
    /** For problem messages. */
    source: string;
    config: Pick<PolicyFileConfig, "environments" | "rules" | "classify" | "protectedPaths" | "maskFields" | "secrets">;
}

/** A configuration with everything it extends merged in. */
export interface LoadedPolicyConfig {
    /** Every file that was read, so that a caller guards each against writes. */
    files: string[];
    configFile: string;
    /** False when there is no file: the defaults apply, and that is not a problem. */
    exists: boolean;
    environments: Environments;
    /** Your rules first, then the extended ones: the first match decides. */
    rules: Rule[];
    classify: ClassifyRule[];
    protectedPaths: { personal: PathLists; company: PathLists };
    maskFields: string[];
    secrets: {
        backends: string[];
        disabledBackends: string[];
        commands: Record<string, string[]>;
        pass: PassSettings;
    };
    /** The `sandbox` key of every file, merged only tighter. */
    sandbox: SandboxPolicyConfig;
    /** Sections of the extended files, merged. */
    sectionDefaults: Record<string, unknown>;
    /** Sections of your own file, as written. */
    sections: Record<string, unknown>;
    /** What the extended files lock, as section names and dotted paths, added up. Your own file breaking one is a
     *  problem, so a caller fails closed; a page shows a value under one as locked. */
    locks: string[];
    /** What is wrong. While there is any, a caller fails closed; the valid entries still apply. */
    problems: PolicyProblem[];
}

const DEFAULT_MAX_DEPTH = 8;

const POLICY_KEYS: ReadonlySet<string> = new Set([
    "environments",
    "rules",
    "classify",
    "protectedPaths",
    "maskFields",
    "secrets",
    "sections",
    "locks",
    "sandbox",
    "extends",
    "$schema",
]);

interface Source {
    file: string;
    value: Record<string, unknown>;
}

interface Reading {
    maxDepth: number;
    files: string[];
    /** The parsed files, each after the files it extends: the weakest first. */
    sources: Source[];
    problems: PolicyProblem[];
    /** The text to read as your own file in place of what is on disk (a save that has not been written yet). */
    rootText?: string;
    /** The real paths already read, and those being read now (for cycles). */
    done: Set<string>;
    open: Set<string>;
}

function realOf(file: string): string {
    try {
        return realpathSync(file);
    } catch {
        return file;
    }
}

function targetsOf(file: string, value: unknown, fail: Fail): string[] {
    if (value === undefined) return [];
    const list = Array.isArray(value) ? value : [value];
    return list.flatMap((item) => {
        if (typeof item !== "string" || item === "") {
            fail("extends", "must be a path, or a list of paths");
            return [];
        }
        return [item.startsWith("~/") ? join(homedir(), item.slice(2)) : resolve(dirname(file), item)];
    });
}

/** Reads one file after the files it extends. Returns false only when the file is not there. */
function read(reading: Reading, file: string, depth: number, from: string): boolean {
    const complain = (source: string, key: string, message: string): void => {
        reading.problems.push({ source, key, message });
    };
    if (depth > reading.maxDepth) {
        complain(from, "extends", `goes more than ${reading.maxDepth} files deep at ${printable(file)}`);
        return true;
    }
    const real = realOf(file);
    if (reading.open.has(real)) {
        complain(from, "extends", `forms a cycle through ${file}`);
        return true;
    }
    if (reading.done.has(real)) return true;
    let text: string;
    try {
        // A byte-order mark, which some editors add, is not part of the JSON.
        text = (depth === 0 && reading.rootText !== undefined ? reading.rootText : readFileSync(file, "utf8")).replace(
            /^\u{feff}/u,
            "",
        );
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
            if (depth > 0) complain(from, "extends", `the file ${file} is not there`);
            return false;
        }
        reading.files.push(file);
        complain(file, "(file)", `cannot read the file (${code ?? errorMessage(error)})`);
        return true;
    }
    reading.files.push(file);
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        // JSON.parse messages can quote the text, so say only that it is not valid.
        complain(file, "(file)", "is not valid JSON");
        return true;
    }
    if (!isObject(value)) {
        complain(file, "(file)", "must hold one JSON object");
        return true;
    }
    reading.open.add(real);
    const fail: Fail = (key, message) => complain(file, key, message);
    for (const target of targetsOf(file, value.extends, fail)) read(reading, target, depth + 1, file);
    reading.open.delete(real);
    reading.done.add(real);
    reading.sources.push({ file, value });
    return true;
}

interface Layer {
    file: string;
    environments: Record<string, EnvironmentConfig>;
    rules: Listed<Rule>[];
    classify: ClassifyRule[];
    protectedPaths: PathLists;
    maskFields: string[];
    secrets: SecretSettings;
    sections: Record<string, unknown>;
    locks: string[];
    sandbox?: SandboxLayer;
}

/** Objects merge key by key; anything else of the later one replaces the earlier. */
function mergeValues(base: unknown, over: unknown): unknown {
    if (!isObject(base) || !isObject(over)) return over;
    const merged = new Map(Object.entries(base));
    for (const [key, value] of Object.entries(over)) {
        merged.set(key, merged.has(key) ? mergeValues(merged.get(key), value) : value);
    }
    // `fromEntries` defines own properties, so a key such as `__proto__` stays a key.
    return Object.fromEntries(merged);
}

function sectionsOf(value: Record<string, unknown>, fail: Fail): Record<string, unknown> {
    const named = Object.fromEntries(Object.entries(value).filter(([key]) => !POLICY_KEYS.has(key)));
    if (value.sections === undefined) return named;
    if (!isObject(value.sections)) {
        fail("sections", "must be an object of sections by name");
        return named;
    }
    return mergeValues(value.sections, named) as Record<string, unknown>;
}

function parseLayer(source: Source, extended: boolean, problems: PolicyProblem[]): Layer {
    const { file, value } = source;
    const fail: Fail = (key, message) => problems.push({ source: file, key, message });
    const part = <T>(key: string, parse: (raw: unknown, fail: Fail) => T, empty: T): T =>
        value[key] === undefined ? empty : parse(value[key], fail);
    const layer: Layer = {
        file,
        environments: part("environments", parseEnvironments, {}),
        rules: part("rules", parseRules, []),
        classify: part("classify", parseClassifyRules, []),
        protectedPaths: part("protectedPaths", parseProtectedPaths, { secret: [], guarded: [] }),
        maskFields: part("maskFields", parseMaskFields, []),
        secrets: part("secrets", parseSecrets, {}),
        sections: sectionsOf(value, fail),
        locks: part("locks", (raw, report) => parseLocks(raw, report, POLICY_KEYS), []),
        ...(value.sandbox === undefined ? {} : { sandbox: parseSandbox(value.sandbox, fail) }),
    };
    checkAgentsSection(layer.sections.agents, fail);
    if (extended && layer.secrets.disabledBackends !== undefined) {
        fail("secrets.disabledBackends", "only your own jig.json turns a backend off");
    }
    if (!extended && layer.locks.length > 0) {
        fail("locks", "only a company file (one that jig.json extends) locks; remove it from your own jig.json");
        layer.locks = [];
    }
    if (extended && Object.hasOwn(layer.sections, "startChecks")) {
        fail("startChecks", "only your own jig.json sets start checks");
        delete layer.sections.startChecks;
    }
    return layer;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

function pathsOf(layers: readonly Layer[]): PathLists {
    return {
        secret: unique(layers.flatMap((layer) => layer.protectedPaths.secret)),
        guarded: unique(layers.flatMap((layer) => layer.protectedPaths.guarded)),
    };
}

/** `extended` is the weakest first; `added` is in the order it was added, and weaker than every file. */
function merge(
    added: readonly Layer[],
    extended: readonly Layer[],
    personal: Layer | undefined,
    problems: PolicyProblem[],
): Omit<LoadedPolicyConfig, "files" | "configFile" | "exists" | "problems"> {
    const own = personal === undefined ? [] : [personal];
    const files = [...extended, ...own];
    const weakestFirst = [...added, ...files];
    // Among additions the earlier one's rules come first.
    const firstMatchOrder = [...own, ...extended.toReversed(), ...added];

    const built = buildEnvironments(
        weakestFirst.map((layer) => ({
            source: layer.file,
            origin: layer === personal ? ("personal" as const) : ("company" as const),
            environments: layer.environments,
        })),
    );
    problems.push(...built.problems);

    // A lock holds whatever the files it comes from say; the person's own sections are held to all of them.
    const locks = unique(extended.flatMap((layer) => layer.locks));
    if (personal !== undefined) problems.push(...lockProblems(locks, personal.sections, personal.file));

    const rules: Rule[] = [];
    for (const layer of firstMatchOrder) {
        for (const { index, item } of layer.rules) {
            const reason = floorViolation(item, built.environments);
            if (reason === undefined) rules.push(item);
            else {
                const message = `${reason} (the rule for tool "${item.tool}")`;
                problems.push({ source: layer.file, key: `rules[${index}].decision`, message });
            }
        }
    }

    const disabled = personal?.secrets.disabledBackends ?? [];
    const backendsOf = (layers: readonly Layer[]) => layers.flatMap((layer) => layer.secrets.backends ?? []);
    const named = files.some((layer) => layer.secrets.backends !== undefined);
    // What code turns on comes on top of what the files name, or of the default.
    const backends = unique([...(named ? backendsOf(files) : ["pass"]), ...backendsOf(added)]);

    return {
        environments: built.environments,
        rules,
        classify: firstMatchOrder.flatMap((layer) => layer.classify),
        protectedPaths: { personal: pathsOf(own), company: pathsOf([...added, ...extended]) },
        maskFields: unique(weakestFirst.flatMap((layer) => layer.maskFields)),
        secrets: {
            backends: backends.filter((name) => !disabled.includes(name)),
            disabledBackends: unique(disabled),
            commands: Object.assign({}, ...weakestFirst.map((layer) => layer.secrets.commands ?? {})),
            pass: Object.assign({}, ...weakestFirst.map((layer) => layer.secrets.pass ?? {})),
        },
        sectionDefaults: extended.reduce<Record<string, unknown>>(
            (all, layer) => mergeValues(all, layer.sections) as Record<string, unknown>,
            {},
        ),
        sections: personal?.sections ?? {},
        locks,
        sandbox: mergeSandbox(
            extended.flatMap((layer) =>
                layer.sandbox === undefined ? [] : [{ file: layer.file, layer: layer.sandbox }],
            ),
            personal?.sandbox === undefined ? undefined : { file: personal.file, layer: personal.sandbox },
            (source, key, message) => problems.push({ source, key, message }),
        ),
    };
}

/** Reads a configuration file and everything it extends. Never throws for what a file holds: each fault is a problem. */
export function loadPolicyConfig(options: {
    file: string;
    maxDepth?: number;
    additions?: readonly PolicyAddition[];
    /**
     * What `file` holds, as text, in place of reading it: the file as a save would leave it. The files it extends are
     * read as usual. It is how a change is checked (extends, locks and all) before anything is written.
     */
    text?: string;
}): LoadedPolicyConfig {
    const configFile = resolve(options.file);
    const reading: Reading = {
        maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
        files: [],
        sources: [],
        problems: [],
        ...(options.text === undefined ? {} : { rootText: options.text }),
        done: new Set(),
        open: new Set(),
    };
    const exists = read(reading, configFile, 0, configFile);
    const { problems } = reading;
    // Your own file is read last. When it could not be parsed there is no personal layer.
    const mine = reading.sources.at(-1)?.file === configFile ? reading.sources.at(-1) : undefined;
    const extended = reading.sources
        .filter((source) => source !== mine)
        .map((source) => parseLayer(source, true, problems));
    const personal = mine === undefined ? undefined : parseLayer(mine, false, problems);
    const added = (options.additions ?? []).map(({ source, config }) =>
        parseLayer({ file: source, value: { ...config } }, true, problems),
    );
    return { files: reading.files, configFile, exists, ...merge(added, extended, personal, problems), problems };
}
