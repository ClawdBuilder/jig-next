// Adding Jig to the packages in Pi's `settings.json`, and taking it out again. Text in, text out; the only other thing
// read is the `package.json` of a package that is listed by its path. The file keeps its indentation, byte-order mark,
// line endings, final newline, key order and everything else that is in it.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expandTilde } from "./paths.ts";

/** Jig for Pi: this package, whose extension judges every tool call inside Pi. */
export const JIG_PI_PACKAGE = "@clawdbuilder/jig-pi";
/** The older Pi package of Jig v1. Listed beside this one, the two register the same tools. */
export const LEGACY_JIG_PACKAGE = "@clawdbuilder/jig";
/** Pi loads the extension from the checkout or from the installed CLI's adjacent pi folder. */
export const PI_PACKAGE_SPEC = resolve(import.meta.dirname, import.meta.url.endsWith(".ts") ? ".." : "pi");

/** Which Jig an entry of `packages` is: this package, or the older one. */
interface Which {
    /** The npm name, and the name of a `package.json` of a package listed by its path. */
    name: string;
    /** The name of a git repository that holds it. */
    repository: string;
}

const JIG_PI: Which = { name: JIG_PI_PACKAGE, repository: "jig-pi" };
const LEGACY_JIG: Which = { name: LEGACY_JIG_PACKAGE, repository: "jig" };

export class PiSettingsError extends Error {
    override name = "PiSettingsError";
}

/** Where a package listed by a relative or `~` path is looked for. */
export interface PiLocation {
    /** Pi's agent folder: a relative path in its settings starts there. */
    piDir: string;
    home: string;
}

/** What a merge had to make, which is all that removal may take away besides the package itself. */
export interface PiCreated {
    createdFile?: boolean;
    /** The `packages` list was not there. */
    createdList?: boolean;
}

export interface PiSettingsMerge extends Required<PiCreated> {
    changed: boolean;
    text: string;
    /** What was added to `packages`; undefined when Jig was listed already. */
    addedSpec: string | undefined;
}

type Json = Record<string, unknown>;

const BOM = "\u{feff}";

const isRecord = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const withoutBom = (text: string): string => text.replace(/^\u{feff}/u, "");

interface Settings {
    settings: Json;
    /** The `packages` list; undefined when there is none. */
    packages: unknown[] | undefined;
}

/** What a settings file holds. No file and an empty one hold an empty object. */
function parsePiSettings(text: string | undefined): Settings {
    const body = withoutBom(text ?? "").trim();
    let value: unknown;
    try {
        value = body === "" ? {} : JSON.parse(body);
    } catch {
        // The parser's message can quote the file.
        throw new PiSettingsError("the settings file is not valid JSON, so Jig leaves it as it is");
    }
    if (!isRecord(value)) throw new PiSettingsError("the settings file does not hold a JSON object");
    const { packages } = value;
    if (packages !== undefined && !Array.isArray(packages)) {
        throw new PiSettingsError("`packages` in the settings file is not a list, so Jig leaves the file as it is");
    }
    return { settings: value, packages };
}

function serialize(value: Json, original: string | undefined): string {
    const body = withoutBom(original ?? "");
    if (body.trim() === "") return `${JSON.stringify(value, null, 2)}\n`;
    const eol = body.includes("\r\n") ? "\r\n" : "\n";
    const indent = /\n([ \t]+)\S/.exec(body)?.[1];
    // A file written on one line stays on one line. An empty object says nothing about how it likes to be written.
    const oneLine = !body.trim().includes("\n") && !/^\{\s*\}$/.test(body.trim());
    const written = JSON.stringify(value, null, oneLine ? undefined : (indent ?? 2)).replaceAll("\n", eol);
    return `${original?.startsWith(BOM) ? BOM : ""}${written}${body.endsWith("\n") ? eol : ""}`;
}

/** The sources Pi reads as git or web addresses. */
const REMOTE = /^(?:git:|github:|https?:\/\/|ssh:\/\/|git:\/\/)/;

/** A repository of that name, whatever its host, owner, ref or `.git` ending. */
function isRepositoryNamed(source: string, repository: string): boolean {
    const address = source
        .replace(REMOTE, "")
        .replace(/^\/\//, "")
        .replace(/^[^/@]+@/, "");
    const path = (address.split(/[@#?]/)[0] ?? "").replace(/\/+$/, "").replace(/\.git$/i, "");
    const named = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf(":")) + 1);
    return path.length > named.length && named.toLowerCase() === repository;
}

function isFolderNamed(source: string, location: PiLocation | undefined, name: string): boolean {
    try {
        const home = location?.home ?? homedir();
        const path = source.startsWith("file://") ? fileURLToPath(source) : expandTilde(source, home);
        const folder = resolve(location?.piDir ?? join(home, ".pi", "agent"), path);
        const manifest: unknown = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
        return isRecord(manifest) && manifest.name === name;
    } catch {
        return false;
    }
}

/** Whether one entry of `packages`, a source or `{ source, ... }`, is that Jig. */
function isEntryOf(which: Which, entry: unknown, location: PiLocation | undefined): boolean {
    const named = isRecord(entry) ? entry.source : entry;
    if (typeof named !== "string") return false;
    const source = named.trim();
    if (source.startsWith("npm:")) {
        const spec = source.slice("npm:".length).trim();
        return spec === which.name || spec.startsWith(`${which.name}@`);
    }
    if (REMOTE.test(source)) return isRepositoryNamed(source, which.repository);
    return source !== "" && !source.startsWith("builtin:") && isFolderNamed(source, location, which.name);
}

const sourceOf = (entry: unknown): string => (isRecord(entry) ? String(entry.source) : String(entry));

function listedSource(which: Which, text: string | undefined, location: PiLocation | undefined): string | undefined {
    const entry = parsePiSettings(text).packages?.find((one) => isEntryOf(which, one, location));
    return entry === undefined ? undefined : sourceOf(entry);
}

/** The source under which Pi's packages list Jig for Pi (`@clawdbuilder/jig-pi`), or undefined when they do not. */
export function listedJigSource(text: string | undefined, location?: PiLocation): string | undefined {
    return listedSource(JIG_PI, text, location);
}

/** Check all entries. A local folder can occur before a second, incompatible registry source. */
export function hasRegistryJigSource(text: string | undefined): boolean {
    return (
        parsePiSettings(text).packages?.some(
            (entry) => sourceOf(entry).trim().startsWith("npm:") && isEntryOf(JIG_PI, entry, undefined),
        ) === true
    );
}

/** The source under which Pi's packages list the older `@clawdbuilder/jig`, or undefined when they do not. */
export function listedLegacyJigSource(text: string | undefined, location?: PiLocation): string | undefined {
    return listedSource(LEGACY_JIG, text, location);
}

/** Whether Jig for Pi is the last of Pi's packages, so that its `tool_call` handler runs after every other one and no
 *  later extension can change a call it judged. */
export function isJigLastInPackages(text: string | undefined, location?: PiLocation): boolean {
    const packages = parsePiSettings(text).packages ?? [];
    return packages.length > 0 && isEntryOf(JIG_PI, packages.at(-1), location);
}

/** Adds `packageSpec` to the end of the packages, unless Jig for Pi is listed already in any form. The older
 *  `@clawdbuilder/jig` does not count: it is the person's to take out, and the doctor says so. `text` is undefined when
 *  there is no file. Throws `PiSettingsError` for a file that cannot be read whole. */
export function mergePiSettings(
    existingText: string | undefined,
    packageSpec: string = PI_PACKAGE_SPEC,
    location?: PiLocation,
): PiSettingsMerge {
    if (!isAbsolute(packageSpec)) throw new PiSettingsError("Pi setup requires an absolute local extension folder");
    const { settings, packages } = parsePiSettings(existingText);
    const listed = packages?.some((entry) => entry === packageSpec || isEntryOf(JIG_PI, entry, location)) === true;
    if (listed) {
        const text = existingText ?? "";
        return { changed: false, text, addedSpec: undefined, createdFile: false, createdList: false };
    }
    settings.packages = [...(packages ?? []), packageSpec];
    return {
        changed: true,
        text: serialize(settings, existingText),
        addedSpec: packageSpec,
        createdFile: existingText === undefined,
        createdList: packages === undefined,
    };
}

/** Takes `addedSpec` out of the packages when it is still there as setup wrote it; an entry the person changed is theirs.
 *  The text is undefined when the merge made the file and nothing is left in it. */
export function unmergePiSettings(
    existingText: string,
    addedSpec: string,
    created: PiCreated = {},
): { text: string | undefined } {
    const { settings, packages } = parsePiSettings(existingText);
    const index = packages?.indexOf(addedSpec) ?? -1;
    if (packages !== undefined && index >= 0) {
        packages.splice(index, 1);
        if (packages.length === 0 && created.createdList === true) delete settings.packages;
    }
    if (created.createdFile === true && Object.keys(settings).length === 0) return { text: undefined };
    return { text: index < 0 ? existingText : serialize(settings, existingText) };
}
