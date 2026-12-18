// File helpers of the workbench's agent setup: reading the person's own jig.json as hostile input, editing its text to
// set or remove `agents.<agent>.configDir`, hiding credentials from the diff, and copying the old file into history.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { createPrivateFile } from "@clawdbuilder/jig-policy";
import { hideValues, holds, removeAt, rewrite, setAt, styleOf } from "./json-text.ts";
import { USER_INFO } from "./ui-connections.ts";
import { isCredentialPath, isSecretReference } from "./ui-connection-shape.ts";

export const MAX_SETTINGS_FILE_BYTES = 1024 * 1024;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

export const digestOf = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** What a target file holds now: its SHA-256 digest, or a marker for missing, not a plain file, or unreadable. */
export function fileDigest(file: string): string {
    try {
        if (!lstatSync(file).isFile()) return "not-file";
        return createHash("sha256").update(readFileSync(file)).digest("hex");
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
    }
}

export type Read = { text: string | undefined } | { problem: string };

/** The person's own jig.json, looked at the way a save will look at it. */
export function readOwn(file: string): Read {
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: undefined };
        return { problem: "jig.json cannot be looked at, so the page will not change it." };
    }
    if (stat.isSymbolicLink()) {
        return {
            problem:
                "jig.json is a link, and the page does not write through links. Replace it with a plain file first.",
        };
    }
    if (!stat.isFile()) return { problem: "jig.json is not a plain file, so the page will not change it." };
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
        return { problem: "jig.json belongs to another user, so the page will not change it." };
    }
    if (stat.size > MAX_SETTINGS_FILE_BYTES) {
        return { problem: "jig.json is too large for the page to change. Edit it by hand." };
    }
    try {
        return { text: readFileSync(file, "utf8") };
    } catch {
        return { problem: "jig.json cannot be read, so the page will not change it." };
    }
}

/** A text for the page to read: no credential that is not a reference, and no user or password in an address. */
export function shownText(text: string | undefined): string | undefined {
    if (text === undefined) return undefined;
    return hideValues(text, isCredentialPath, isSecretReference).replace(USER_INFO, "$1•••@");
}

function parseRoot(readText: string): { parsed?: Record<string, unknown>; problem?: string } {
    const body = readText.replace(/^\ufeff/u, "");
    if (body.trim() === "") return { parsed: {} };
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return { problem: "Your jig.json is not valid JSON, so the page cannot change it." };
    }
    if (!isRecord(parsed)) {
        return { problem: "Your jig.json is not one JSON object, so the page cannot change it." };
    }
    if (parsed.agents !== undefined && !isRecord(parsed.agents)) {
        return { problem: 'Your jig.json\'s "agents" is not an object, so the page cannot change it.' };
    }
    return { parsed };
}

/** The edits that set `agents.<agent>.configDir` in jig.json, preserving its formatting where possible. */
export function editJigText(
    readText: string | undefined,
    agent: string,
    portable: string,
): { text: string; problem?: string } {
    const fresh = `${JSON.stringify({ agents: { [agent]: { configDir: portable } } }, null, 2)}\n`;
    if (readText === undefined) return { text: fresh };
    const body = readText.replace(/^\ufeff/u, "");
    if (body.trim() === "") return { text: fresh };
    const { parsed, problem } = parseRoot(readText);
    if (problem !== undefined || parsed === undefined)
        return { text: readText, ...(problem === undefined ? {} : { problem }) };
    const current = isRecord(parsed.agents) ? parsed.agents[agent] : undefined;
    if (current !== undefined && !isRecord(current)) {
        return {
            text: readText,
            problem: `agents.${agent} in your jig.json is not an object, so the page cannot change it.`,
        };
    }
    const after = structuredClone(parsed) as Record<string, unknown>;
    const agents: Record<string, unknown> = isRecord(after.agents) ? after.agents : {};
    if (!isRecord(after.agents)) after.agents = agents;
    const currentOne = agents[agent];
    const one: Record<string, unknown> = isRecord(currentOne) ? currentOne : {};
    if (!isRecord(currentOne)) agents[agent] = one;
    one.configDir = portable;
    const style = styleOf(readText);
    const spliced = setAt(body, ["agents", agent, "configDir"], portable, style);
    if (spliced !== undefined && holds(spliced, after)) {
        return { text: `${readText.startsWith("\ufeff") ? "\ufeff" : ""}${spliced}` };
    }
    return { text: rewrite(after, style) };
}

/** The edits that remove `agents.<agent>.configDir` from jig.json, preserving its formatting where possible. */
export function removeJigConfigDir(readText: string | undefined, agent: string): { text?: string; problem?: string } {
    if (readText === undefined) return {};
    const { parsed, problem } = parseRoot(readText);
    if (problem !== undefined || parsed === undefined) return { ...(problem === undefined ? {} : { problem }) };
    const current = isRecord(parsed.agents) ? parsed.agents[agent] : undefined;
    if (!isRecord(current) || !Object.hasOwn(current, "configDir")) return { text: readText };
    const body = readText.replace(/^\ufeff/u, "");
    const after = structuredClone(parsed) as Record<string, unknown>;
    const agents = after.agents as Record<string, unknown>;
    const one = agents[agent] as Record<string, unknown>;
    delete one.configDir;
    if (Object.keys(one).length === 0) delete agents[agent];
    if (Object.keys(agents).length === 0) delete after.agents;
    const spliced = removeAt(body, ["agents", agent, "configDir"]);
    if (spliced !== undefined && holds(spliced, after)) {
        return { text: `${readText.startsWith("\ufeff") ? "\ufeff" : ""}${spliced}` };
    }
    return { text: rewrite(after, styleOf(readText)) };
}

/** The folders earlier recorded setups for this agent wrote into, from `setup-list.json`, when readable. */
export function manifestFolders(stateDir: string, agent: string): string[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path.join(stateDir, "setup-list.json"), "utf8"));
    } catch {
        return [];
    }
    const manifest = isRecord(parsed) && isRecord(parsed.agents) ? parsed.agents[agent] : undefined;
    const changes = isRecord(manifest) && Array.isArray(manifest.changes) ? manifest.changes : undefined;
    if (changes === undefined) return [];
    const folders = new Set<string>();
    for (const change of changes) {
        if (!isRecord(change) || typeof change.target !== "string") continue;
        const base = path.basename(change.target);
        if (base === "settings.json" || base === "opencode.json" || base === "jig-sh") {
            folders.add(path.resolve(path.dirname(change.target)));
        } else if (base === "jig.js") folders.add(path.resolve(path.dirname(change.target), ".."));
    }
    return [...folders];
}

/** Copies the old jig.json into settings-history, mode 0600; never writes over another copy. */
export function copyOld(folder: string, text: string, now: Date): string {
    const stamp = now
        .toISOString()
        .replace(/\.\d+Z$/, "Z")
        .replaceAll(":", "-");
    for (let n = 0; n < 50; n++) {
        const target = path.join(folder, `${stamp}${n === 0 ? "" : `-${n + 1}`}-jig.json`);
        if (existsSync(target)) continue;
        createPrivateFile(target, text);
        return target;
    }
    throw new Error("too many copies in one second");
}
