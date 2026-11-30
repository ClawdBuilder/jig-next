// Pins of upstream tool lists: what each tool of a vendor's MCP server was called, said and took when it was last
// accepted. A server whose tools changed since then is not exposed, so a tool cannot turn into something else unseen.
import { createPrivateFile, privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { digestOf } from "./canonical.ts";

export interface UpstreamToolPin {
    name: string;
    description: string;
    inputSchema: unknown;
}

export type PinCheck =
    | { ok: true; hash: string; pinned?: true }
    | { ok: false; reason: string; expected?: string; actual: string };

export interface PinTarget {
    stateDir: string;
    /** The upstream's name in `jig.json`. */
    name: string;
    tools: readonly UpstreamToolPin[];
}

const FOLDER = "connector-pins";

const byName = (a: UpstreamToolPin, b: UpstreamToolPin): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function pinned(tools: readonly UpstreamToolPin[]): UpstreamToolPin[] {
    return tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })).sort(byName);
}

export function hashUpstreamTools(tools: readonly UpstreamToolPin[]): string {
    return `sha256:${digestOf(pinned(tools))}`;
}

/** The pin file of an upstream. A name that is not a plain file name keeps a digest, so two names never share a file. */
export function pinFilePath(stateDir: string, name: string): string {
    const plain = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
    const safe = plain === name && plain !== "" ? plain : `${plain}-${digestOf(name).slice(0, 12)}`;
    return join(stateDir, FOLDER, `${safe}.json`);
}

function pinText({ name, tools }: PinTarget, now: Date): string {
    const pin = { version: 1, name, hash: hashUpstreamTools(tools), pinnedAt: now.toISOString(), tools: pinned(tools) };
    return `${JSON.stringify(pin, null, 4)}\n`;
}

/** Pins the tools as they are now, in place of any pin there was. Only for a person's own act, such as setup. */
export function savePin(target: PinTarget, now: Date = new Date()): string {
    privateDirIn(target.stateDir, FOLDER);
    replacePrivateFile(pinFilePath(target.stateDir, target.name), pinText(target, now));
    return hashUpstreamTools(target.tools);
}

interface Stored {
    hash: string;
    tools: UpstreamToolPin[];
}

/** The stored pin, `absent` when there is no file, and `unreadable` for anything else: that is never a first use. */
function readPin(file: string): Stored | "absent" | "unreadable" {
    try {
        const value = JSON.parse(readFileSync(file, "utf8")) as Partial<Stored> | null;
        if (typeof value?.hash !== "string") return "unreadable";
        return { hash: value.hash, tools: Array.isArray(value.tools) ? value.tools : [] };
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable";
    }
}

/** Which tools differ, by name. */
function differences(before: readonly UpstreamToolPin[], after: readonly UpstreamToolPin[]): string {
    const was = new Map(before.map((tool) => [tool?.name, digestOf(tool)]));
    const is = new Map(pinned(after).map((tool) => [tool.name, digestOf(tool)]));
    const changes = [
        ...[...is.keys()].filter((name) => was.has(name) && was.get(name) !== is.get(name)).map((n) => `changed ${n}`),
        ...[...is.keys()].filter((name) => !was.has(name)).map((name) => `added ${name}`),
        ...[...was.keys()].filter((name) => !is.has(name)).map((name) => `removed ${name}`),
    ];
    return changes.slice(0, 10).join(", ");
}

/**
 * Whether the tools are the pinned ones. Without a pin, `acceptNew` writes one (trust on first use); otherwise the tools
 * are refused. A pin that is there is never overwritten here.
 */
export function checkPin(target: PinTarget & { acceptNew?: boolean; now?: Date }): PinCheck {
    const actual = hashUpstreamTools(target.tools);
    const file = pinFilePath(target.stateDir, target.name);
    let stored = readPin(file);
    if (stored === "absent") {
        if (target.acceptNew !== true) {
            return { ok: false, reason: `upstream tools are not pinned yet (no pin at ${file})`, actual };
        }
        privateDirIn(target.stateDir, FOLDER);
        try {
            createPrivateFile(file, pinText(target, target.now ?? new Date()));
            return { ok: true, hash: actual, pinned: true };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            // Another process pinned it just now: its pin counts.
            stored = readPin(file);
        }
    }
    if (typeof stored === "string") {
        return { ok: false, reason: `the pin at ${file} cannot be read`, actual };
    }
    if (stored.hash === actual) return { ok: true, hash: actual };
    const what = differences(stored.tools, target.tools);
    return {
        ok: false,
        reason: `tool list changed since pinned${what === "" ? "" : ` (${what})`}; check the change, then delete ${file} or pin it again`,
        expected: stored.hash,
        actual,
    };
}
