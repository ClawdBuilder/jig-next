// Connectors that are not built in: a package or a file named in the `connectors` section of `jig.json`. Loading one runs
// its code, so names are resolved from the settings folder, never from the agent's working folder. One that does not load
// gives a line for the status instead of stopping the gateway.
import type { ConnectorModule, EngineTool } from "@clawdbuilder/jig-protocol";
import { errorMessage, oneLine } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const CONNECTORS_SECTION = "connectors";

export type LoadedConnector = { connector: ConnectorModule } | { error: string };

/** What loading connectors needs of a runtime. */
type Registry = Pick<Runtime, "api" | "configFile">;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isName = (value: unknown): value is string => typeof value === "string" && value !== "";

/** `{ "<any name>": "<package or path>" }`, so that your entries add to a company's. */
export function validateConnectorsSection(raw: unknown): readonly string[] {
    if (!isRecord(raw)) return [`${CONNECTORS_SECTION}: must be an object that maps a name to a package or a path`];
    return Object.entries(raw).flatMap(([name, value]) =>
        isName(value) ? [] : [`${CONNECTORS_SECTION}.${name}: must be a package name or a path`],
    );
}

function toolProblem(tool: unknown, index: number): string | undefined {
    if (!isRecord(tool)) return `tools[${index}] is not a tool`;
    const text = ["tool", "plugin", "label", "description"].find((key) => !isName(tool[key]));
    if (text !== undefined) return `tools[${index}] needs ${text}`;
    const code = ["classify", "execute"].find((key) => typeof tool[key] !== "function");
    if (code !== undefined) return `the tool ${String(tool.tool)} needs a ${code} function`;
    if (tool.preview !== undefined && typeof tool.preview !== "function") {
        return `the tool ${String(tool.tool)} has a preview that is not a function`;
    }
    return isRecord(tool.input) ? undefined : `the tool ${String(tool.tool)} needs an input schema`;
}

/** Why a value is not a `ConnectorModule`, or undefined when it is one. */
export function connectorProblem(value: unknown): string | undefined {
    if (!isRecord(value)) return "it exports no connector (connector, default or createConnector)";
    if (!isName(value.name) || !isName(value.version)) return "a connector needs a name and a version";
    if (!Array.isArray(value.tools)) return "a connector needs a list of tools";
    const sections = value.sections ?? [];
    if (!Array.isArray(sections) || !sections.every((s) => isName(s?.name) && typeof s.validate === "function")) {
        return "each section needs a name and a validate function";
    }
    return (value.tools as EngineTool[]).map(toolProblem).find((problem) => problem !== undefined);
}

/** What to import for a specifier: a file for a path, else the package as installed beside the settings. */
function targetOf(specifier: string, baseDir: string): string {
    if (specifier.startsWith(".") || isAbsolute(specifier)) return pathToFileURL(resolve(baseDir, specifier)).href;
    try {
        return pathToFileURL(createRequire(join(baseDir, "jig.json")).resolve(specifier)).href;
    } catch {
        // Not installed beside the settings: the package installed beside the gateway, if there is one.
        return specifier;
    }
}

export async function loadConnectorModule(
    specifier: string,
    baseDir: string = process.cwd(),
): Promise<LoadedConnector> {
    const failed = (why: string): LoadedConnector => ({
        error: oneLine(`connector ${specifier} did not load: ${why}`, 500),
    });
    try {
        const module = (await import(targetOf(specifier, baseDir))) as Record<string, unknown>;
        const factory = module.createConnector as (() => unknown) | undefined;
        const found = module.connector ?? module.default ?? (await factory?.());
        const problem = connectorProblem(found);
        return problem === undefined ? { connector: found as ConnectorModule } : failed(problem);
    } catch (error) {
        return failed(errorMessage(error));
    }
}

/** Loads each connector the `connectors` section names and hands it to `take`. What does not load, and what is wrong with
 *  the section, is a note. */
export async function loadConnectorsSection(
    runtime: Registry,
    take: (connector: ConnectorModule) => void,
    note: (text: string) => void,
): Promise<void> {
    for (const problem of runtime.api.config.problems(CONNECTORS_SECTION)) {
        note(`${CONNECTORS_SECTION} is left out: ${problem}`);
    }
    const section = runtime.api.config.section(CONNECTORS_SECTION) as Record<string, string> | undefined;
    for (const specifier of Object.values(section ?? {})) {
        const loaded = await loadConnectorModule(specifier, runtime.configFile.dir);
        if ("error" in loaded) note(loaded.error);
        else take(loaded.connector);
    }
}

/**
 * Gives a runtime that serves no MCP the connectors the gateway's would have: the ones built in, then the ones of the
 * `connectors` section. A connector's code may add rules, gates, mask fields and environments, so a runtime without one
 * would allow more and hide less than the gateway does. Upstreams are left out: they only bring tools.
 */
export async function startConnectors(
    runtime: Runtime,
    builtIn: readonly ConnectorModule[],
    note: (text: string) => void,
): Promise<void> {
    const take = (connector: ConnectorModule): void => {
        try {
            runtime.registerConnector(connector);
        } catch (error) {
            note(`connector ${connector.name} did not start: ${errorMessage(error)}`);
        }
    };
    runtime.api.config.registerSection(CONNECTORS_SECTION, validateConnectorsSection);
    // The gateway's own name, which no connector can have there either.
    take({ name: "jig", version: "0", tools: [] });
    for (const connector of builtIn) take(connector);
    await loadConnectorsSection(runtime, take, note);
    for (const problem of runtime.watchProblems()) note(problem);
}
