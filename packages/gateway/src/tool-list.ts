// How an `EngineTool` looks in an MCP tool list: its schema as plain JSON, without the actions this gateway does not
// offer, and with a `dir` parameter for a tool that works on a folder.
import type { EngineTool, JsonSchema } from "@clawdbuilder/jig-protocol";

export const DIR_DESCRIPTION =
    "The folder this call works in, as an absolute path. Default: the folder the gateway was started in.";

export interface ToolListEntry {
    name: string;
    title: string;
    description: string;
    inputSchema: JsonSchema;
    /** The connector that brought the tool. */
    connector: string;
    /** Whether `dir` in the arguments is the call's working folder rather than the tool's own parameter. */
    usesFolder: boolean;
    /** The values of `action` that this gateway refuses. */
    notOffered: readonly string[];
}

export interface SchemaOptions {
    usesFolder?: boolean | undefined;
    notOffered?: readonly string[] | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Leaves out the lines of a description that document one of these actions, such as `- purge: removes orders`. */
function withoutActionLines(text: string, actions: readonly string[]): string {
    if (actions.length === 0) return text;
    const names = actions.map((action) => action.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const documents = new RegExp(`^\\s*(?:[-*•]\\s+)?[\`"']?(?:${names})[\`"']?(?![\\w-])\\s*(?::|—|–|-\\s|\\()`);
    return text
        .split("\n")
        .filter((line) => !documents.test(line))
        .join("\n");
}

function offerOnly(tool: string, properties: Record<string, unknown>, notOffered: readonly string[]): void {
    const action = properties.action;
    if (!isRecord(action)) return;
    if (Array.isArray(action.enum)) {
        const offered = action.enum.filter((value) => !notOffered.includes(value as string));
        if (offered.length === 0) throw new Error(`${tool}: none of its actions is offered`);
        action.enum = offered;
    }
    if (typeof action.description === "string") {
        action.description = withoutActionLines(action.description, notOffered);
    }
}

/** The tool's parameters as the schema of an MCP tool. The tool's own schema is not changed. */
export function mcpInputSchema(tool: string, input: JsonSchema, options: SchemaOptions = {}): JsonSchema {
    // A JSON round trip keeps what travels: a TypeBox schema's own symbols stay behind.
    const schema = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
    if (schema.type !== undefined && schema.type !== "object") {
        throw new Error(`${tool}: its parameters must be a JSON Schema of an object`);
    }
    schema.type = "object";
    const properties = isRecord(schema.properties) ? schema.properties : {};
    if (options.notOffered !== undefined && options.notOffered.length > 0) {
        offerOnly(tool, properties, options.notOffered);
    }
    if (options.usesFolder === true) {
        if (Object.hasOwn(properties, "dir")) {
            throw new Error(`${tool}: it works on a folder and has a "dir" parameter of its own`);
        }
        properties.dir = { type: "string", description: DIR_DESCRIPTION };
    }
    if (Object.keys(properties).length > 0) schema.properties = properties;
    return schema;
}

export function describeTool(tool: EngineTool, connector: string, notOffered: readonly string[] = []): ToolListEntry {
    const usesFolder = tool.usesFolder === true;
    return {
        name: tool.tool,
        title: tool.label,
        description: withoutActionLines(tool.description, notOffered),
        inputSchema: mcpInputSchema(tool.tool, tool.input, { usesFolder, notOffered }),
        connector,
        usesFolder,
        notOffered: [...notOffered],
    };
}
