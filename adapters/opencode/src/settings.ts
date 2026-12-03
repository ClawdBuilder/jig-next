// Adding Jig's MCP server to OpenCode's `opencode.json`, and taking it out again. Text in, text out. Only
// `opencode.json` is ever written: `opencode.jsonc`, which a person or another tool may manage, is only read, by the
// doctor. The file keeps its indentation, byte-order mark, line endings, final newline, key order and everything else
// that is in it, the other MCP servers among them.
//
// OpenCode v2 reads its servers from `mcp.servers`, and still takes the older flat `mcp` map. A file that lists its
// servers flat gets Jig's entry flat beside them, so that the way OpenCode reads the others does not change.
import { isDeepStrictEqual } from "node:util";
import { gatewayToolIds, JIG_SERVER_NAME } from "./mcp-entry.ts";
import type { JigServerEntry } from "./mcp-entry.ts";

export class OpenCodeSettingsError extends Error {
    override name = "OpenCodeSettingsError";
}

/** Where a file keeps its MCP servers: in `mcp.servers`, or in `mcp` itself. */
export type McpShape = "servers" | "flat";

/** One of OpenCode's permission rules. */
export interface PermissionRule {
    action: string;
    resource: string;
    effect: "allow" | "ask" | "deny";
}

/** The rules `--allow-gateway-tools` adds: each of the gateway's tools by its exact id, never `jig_*`. The gateway
 *  asks its own question, with a preview, before any of them changes something. */
export const gatewayToolRules = (): PermissionRule[] =>
    gatewayToolIds().map((action) => ({ action, resource: "*", effect: "allow" }));

/** What a merge had to make, which is all that removal may take away besides what it added. */
export interface OpenCodeCreated {
    createdFile?: boolean;
    /** There was no `mcp`. */
    createdMcp?: boolean;
    /** There was no `mcp.servers`. */
    createdServers?: boolean;
    /** There was no `permissions` list. */
    createdPermissions?: boolean;
}

/** What a merge did: what removal works from. */
export interface OpenCodeApplied extends OpenCodeCreated {
    shape: McpShape;
    /** The `jig` entry written; undefined when the one there was this one already. */
    entry?: JigServerEntry;
    /** The `jig` entry that was there before and was replaced, to put back. */
    previous?: unknown;
    addedRules: PermissionRule[];
}

export interface OpenCodeConfigMerge extends OpenCodeApplied {
    changed: boolean;
    text: string;
}

export interface OpenCodeMergeInput {
    entry: JigServerEntry;
    /** Also allow the gateway's tools in OpenCode's permissions. Default false. */
    allowGatewayTools?: boolean;
}

type Json = Record<string, unknown>;

const BOM = "\u{feff}";

const isRecord = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const withoutBom = (text: string): string => text.replace(/^\u{feff}/u, "");

/** Throws `OpenCodeSettingsError` for a settings value whose `mcp` or `permissions` Jig cannot add to. */
function checkShape(config: Json): void {
    const { mcp, permissions } = config;
    if (mcp !== undefined && !isRecord(mcp)) {
        throw new OpenCodeSettingsError("`mcp` in the settings file is not an object, so Jig leaves the file as it is");
    }
    if (isRecord(mcp) && mcp.servers !== undefined && !isRecord(mcp.servers)) {
        throw new OpenCodeSettingsError(
            "`mcp.servers` in the settings file is not an object, so Jig leaves it as it is",
        );
    }
    if (permissions !== undefined && !Array.isArray(permissions)) {
        throw new OpenCodeSettingsError("`permissions` in the settings file is not a list, so Jig leaves it as it is");
    }
}

/** What a settings file holds. No file and an empty one hold an empty object. */
function parseConfig(text: string | undefined): Json {
    const body = withoutBom(text ?? "").trim();
    let value: unknown;
    try {
        value = body === "" ? {} : JSON.parse(body);
    } catch {
        // The parser's message can quote the file.
        throw new OpenCodeSettingsError("the settings file is not valid JSON, so Jig leaves it as it is");
    }
    if (!isRecord(value)) throw new OpenCodeSettingsError("the settings file does not hold a JSON object");
    checkShape(value);
    return value;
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

/** Where a value of `mcp` keeps its servers. An empty or missing `mcp` takes the v2 shape. */
function shapeOf(mcp: Json | undefined): McpShape {
    if (mcp === undefined || Object.hasOwn(mcp, "servers") || Object.keys(mcp).length === 0) return "servers";
    return "flat";
}

/** Jig's entry among a settings value's MCP servers, in whichever shape it has, or undefined. */
export function jigServerOf(config: unknown): { shape: McpShape; entry: unknown } | undefined {
    if (!isRecord(config) || !isRecord(config.mcp)) return undefined;
    const { mcp } = config;
    if (isRecord(mcp.servers) && Object.hasOwn(mcp.servers, JIG_SERVER_NAME)) {
        return { shape: "servers", entry: mcp.servers[JIG_SERVER_NAME] };
    }
    if (Object.hasOwn(mcp, JIG_SERVER_NAME)) return { shape: "flat", entry: mcp[JIG_SERVER_NAME] };
    return undefined;
}

/** The rules of a settings value that deny one of Jig's tools, or all of them: they would stop every gateway call. */
export function denyRulesForJig(config: unknown): PermissionRule[] {
    if (!isRecord(config) || !Array.isArray(config.permissions)) return [];
    return config.permissions.filter(
        (rule): rule is PermissionRule =>
            isRecord(rule) &&
            rule.effect === "deny" &&
            typeof rule.action === "string" &&
            (rule.action === `${JIG_SERVER_NAME}_*` || gatewayToolIds().includes(rule.action)),
    );
}

/** Puts Jig's entry among the MCP servers, unless it is there as it is, and with `allowGatewayTools` appends the rules
 *  that are not there yet. `existingText` is undefined when there is no file. Throws `OpenCodeSettingsError` for a file
 *  that cannot be read whole. */
export function mergeOpenCodeConfig(existingText: string | undefined, input: OpenCodeMergeInput): OpenCodeConfigMerge {
    const config = parseConfig(existingText);
    const found = config.mcp as Json | undefined;
    const shape = shapeOf(found);
    const mcp: Json = found ?? {};
    const hadServers = isRecord(mcp.servers);
    const container: Json = shape === "flat" ? mcp : hadServers ? (mcp.servers as Json) : {};
    const current = container[JIG_SERVER_NAME];
    const writes = !isDeepStrictEqual(current, input.entry);
    const permissions: unknown[] = (config.permissions as unknown[] | undefined) ?? [];
    const addedRules =
        input.allowGatewayTools === true
            ? gatewayToolRules().filter((rule) => !permissions.some((one) => isDeepStrictEqual(one, rule)))
            : [];
    const changed = writes || addedRules.length > 0;
    const createdFile = changed && existingText === undefined;
    if (!changed) return { changed, text: existingText ?? "", shape, addedRules, createdFile };
    if (writes) {
        container[JIG_SERVER_NAME] = input.entry;
        if (shape === "servers" && !hadServers) mcp.servers = container;
        if (found === undefined) config.mcp = mcp;
    }
    const createdPermissions = addedRules.length > 0 && config.permissions === undefined;
    if (addedRules.length > 0) config.permissions = [...permissions, ...addedRules];
    return {
        changed,
        text: serialize(config, existingText),
        shape,
        ...(writes ? { entry: input.entry } : {}),
        ...(writes && current !== undefined ? { previous: current } : {}),
        addedRules,
        createdFile,
        createdMcp: writes && found === undefined,
        createdServers: writes && shape === "servers" && !hadServers,
        createdPermissions,
    };
}

/** Takes out what a merge added, where it is still as the merge wrote it: what the person changed is theirs. The entry
 *  that was replaced comes back. The text is undefined when the merge made the file and nothing is left in it. */
export function unmergeOpenCodeConfig(existingText: string, applied: OpenCodeApplied): { text: string | undefined } {
    const config = parseConfig(existingText);
    let changed = false;
    const mcp = config.mcp;
    if (applied.entry !== undefined && isRecord(mcp)) {
        const container = applied.shape === "servers" ? mcp.servers : mcp;
        if (isRecord(container) && isDeepStrictEqual(container[JIG_SERVER_NAME], applied.entry)) {
            if (applied.previous === undefined) delete container[JIG_SERVER_NAME];
            else container[JIG_SERVER_NAME] = applied.previous;
            changed = true;
            if (applied.createdServers === true && isRecord(mcp.servers) && Object.keys(mcp.servers).length === 0) {
                delete mcp.servers;
            }
            if (applied.createdMcp === true && Object.keys(mcp).length === 0) delete config.mcp;
        }
    }
    const { permissions } = config;
    if (applied.addedRules.length > 0 && Array.isArray(permissions)) {
        for (const rule of applied.addedRules) {
            const index = permissions.findIndex((one) => isDeepStrictEqual(one, rule));
            if (index < 0) continue;
            permissions.splice(index, 1);
            changed = true;
        }
        if (applied.createdPermissions === true && permissions.length === 0) delete config.permissions;
    }
    if (applied.createdFile === true && Object.keys(config).length === 0) return { text: undefined };
    return { text: changed ? serialize(config, existingText) : existingText };
}
