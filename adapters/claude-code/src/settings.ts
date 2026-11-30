// Merging Jig's entries into a settings file of the person's, and taking them out again. Pure: text in, text out. The
// file keeps its indentation, byte-order mark, line endings, final newline and key order. A value of the person's is
// never overwritten unless the caller lists its key, and removal takes out only what the merge put there and the person
// has not changed since.
import { isDeepStrictEqual } from "node:util";

export interface SettingsEntry {
    /** The keys that lead to the value, or to the list that holds it. */
    path: string[];
    value: unknown;
    /** True for one item of a list. */
    item: boolean;
}

export interface SettingsRecord {
    /** There was no file. */
    createdFile: boolean;
    added: SettingsEntry[];
    /** Objects and lists the merge made, outermost first. */
    created: string[][];
    already: SettingsEntry[];
    /** Where the person's value differs from what Jig wants, and was kept. */
    conflicts: { path: string[]; wanted: unknown; found: unknown }[];
    /** Values the caller listed to be overwritten, with what was there. */
    replaced: { path: string[]; value: unknown; previous: unknown }[];
}

export class SettingsError extends Error {
    override name = "SettingsError";
}

type Json = Record<string, unknown>;

const BOM = "\u{feff}";

const isRecord = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** The object a settings file holds. No file and an empty one hold an empty object. */
export function parseSettings(text: string | undefined): Json {
    const body = (text ?? "").replace(/^\u{feff}/u, "").trim();
    if (body === "") return {};
    let value: unknown;
    try {
        value = JSON.parse(body);
    } catch {
        // The parser's message can quote the file, which may hold a key.
        throw new SettingsError("the settings file is not valid JSON, so Jig leaves it as it is");
    }
    if (!isRecord(value)) throw new SettingsError("the settings file does not hold a JSON object");
    return value;
}

function serialize(value: Json, original: string | undefined): string {
    if (original === undefined || original.replace(/^\u{feff}/u, "").trim() === "") {
        return `${JSON.stringify(value, null, 2)}\n`;
    }
    const body = original.replace(/^\u{feff}/u, "");
    const eol = body.includes("\r\n") ? "\r\n" : "\n";
    const indent = /\n([ \t]+)\S/.exec(body)?.[1];
    // A file written on one line stays on one line. An empty object says nothing about how it likes to be written.
    const oneLine = !body.trim().includes("\n") && !/^\{\s*\}$/.test(body.trim());
    const written = JSON.stringify(value, null, oneLine ? undefined : (indent ?? 2)).replaceAll("\n", eol);
    return `${original.startsWith(BOM) ? BOM : ""}${written}${body.endsWith("\n") ? eol : ""}`;
}

/** What makes two list items the same entry, even when the rest differs: a credential's path or variable name. */
function identityOf(item: unknown): string | undefined {
    if (!isRecord(item)) return undefined;
    for (const key of ["path", "name"]) if (typeof item[key] === "string") return `${key}:${item[key]}`;
    return undefined;
}

interface Merge {
    record: SettingsRecord;
    overwrite: ReadonlySet<string>;
}

function mergeList(found: unknown[], wanted: readonly unknown[], path: string[], { record }: Merge): void {
    for (const value of wanted) {
        if (found.some((item) => isDeepStrictEqual(item, value))) {
            record.already.push({ path, value, item: true });
            continue;
        }
        const identity = identityOf(value);
        const rival = identity === undefined ? undefined : found.find((item) => identityOf(item) === identity);
        if (rival !== undefined) {
            record.conflicts.push({ path, wanted: value, found: rival });
            continue;
        }
        found.push(value);
        record.added.push({ path, value, item: true });
    }
}

function mergeObject(target: Json, wants: Json, base: string[], merge: Merge): void {
    const { record, overwrite } = merge;
    for (const [key, wanted] of Object.entries(wants)) {
        const path = [...base, key];
        const there = Object.hasOwn(target, key);
        if (isRecord(wanted) || Array.isArray(wanted)) {
            const list = Array.isArray(wanted);
            if (list && wanted.length === 0) continue;
            if (!there) {
                target[key] = list ? [] : {};
                record.created.push(path);
            }
            const found = target[key];
            if (list && Array.isArray(found)) mergeList(found, wanted, path, merge);
            else if (!list && isRecord(found)) mergeObject(found, wanted as Json, path, merge);
            else record.conflicts.push({ path, wanted, found });
        } else if (!there) {
            target[key] = wanted;
            record.added.push({ path, value: wanted, item: false });
        } else if (isDeepStrictEqual(target[key], wanted)) {
            record.already.push({ path, value: wanted, item: false });
        } else if (overwrite.has(path.join("."))) {
            record.replaced.push({ path, value: wanted, previous: target[key] });
            target[key] = wanted;
        } else {
            record.conflicts.push({ path, wanted, found: target[key] });
        }
    }
}

/** Adds what is missing. `text` is undefined when there is no file; `overwrite` names keys, such as
 *  `sandbox.enabled`, whose value may be replaced. Throws `SettingsError` for a file that cannot be read whole. */
export function mergeSettings(
    text: string | undefined,
    wants: Readonly<Json>,
    options: { overwrite?: readonly string[] } = {},
): { text: string; changed: boolean; record: SettingsRecord } {
    const settings = parseSettings(text);
    const record: SettingsRecord = {
        createdFile: text === undefined,
        added: [],
        created: [],
        already: [],
        conflicts: [],
        replaced: [],
    };
    mergeObject(settings, structuredClone(wants) as Json, [], { record, overwrite: new Set(options.overwrite) });
    const changed = record.added.length > 0 || record.replaced.length > 0;
    const next = changed || text === undefined ? serialize(settings, text) : text;
    return { text: next, changed, record };
}

/** The object that holds the last key of a path, when the path still leads there. */
function holderOf(settings: Json, path: readonly string[]): { holder: Json; key: string } | undefined {
    let holder: Json = settings;
    for (const key of path.slice(0, -1)) {
        const next = Object.hasOwn(holder, key) ? holder[key] : undefined;
        if (!isRecord(next)) return undefined;
        holder = next;
    }
    const key = path.at(-1);
    return key !== undefined && Object.hasOwn(holder, key) ? { holder, key } : undefined;
}

function removeEntry(settings: Json, { path, value, item }: SettingsEntry): boolean {
    const at = holderOf(settings, path);
    if (at === undefined) return false;
    const found = at.holder[at.key];
    if (!item) {
        if (!isDeepStrictEqual(found, value)) return false;
        delete at.holder[at.key];
        return true;
    }
    if (!Array.isArray(found)) return false;
    const index = found.findIndex((one) => isDeepStrictEqual(one, value));
    if (index < 0) return false;
    found.splice(index, 1);
    return true;
}

const isEmpty = (value: unknown): boolean =>
    Array.isArray(value) ? value.length === 0 : isRecord(value) && Object.keys(value).length === 0;

/** Takes out what a merge put in. The text is undefined when the merge made the file and nothing is left in it. */
export function unmergeSettings(text: string, record: SettingsRecord): { text: string | undefined } {
    const settings = parseSettings(text);
    let changed = false;
    for (const entry of record.added.toReversed()) changed = removeEntry(settings, entry) || changed;
    for (const { path, value, previous } of record.replaced) {
        const at = holderOf(settings, path);
        if (at === undefined || !isDeepStrictEqual(at.holder[at.key], value)) continue;
        at.holder[at.key] = previous;
        changed = true;
    }
    for (const path of record.created.toReversed()) {
        const at = holderOf(settings, path);
        if (at === undefined || !isEmpty(at.holder[at.key])) continue;
        delete at.holder[at.key];
        changed = true;
    }
    if (record.createdFile && isEmpty(settings)) return { text: undefined };
    return { text: changed ? serialize(settings, text) : text };
}
