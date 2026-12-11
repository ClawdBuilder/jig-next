// `jig-gateway --probe`: tests one saved connection for a person and ends. It is how the workbench's "Test connection"
// button reaches a connector without the CLI loading one: the CLI starts this program, writes one JSON request to its
// standard input and reads one JSON line from its standard output.
//
// The runtime is made as the gateway makes it (the same settings, state folder and records, with the agent name
// "jig-ui"), with the connectors the caller built in, and nothing else: no MCP server, no upstream, no sandbox. The test
// is judged and recorded by `Runtime.probe`. Whatever goes wrong is an answer with `ok: false`: the program always
// prints exactly one line and ends with status 0, and it never prints what the runtime did not clean.
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ConnectorProbeOutcome, Runtime } from "@clawdbuilder/jig-runtime";
import { parseArgs } from "node:util";
import { folderOption } from "./folder-option.ts";

/** The most the request may be. It names a connector and at most an environment and a cluster. */
export const MAX_PROBE_REQUEST_BYTES = 4096;
/** The name the records give the workbench as the one who asked. */
export const PROBE_AGENT = "jig-ui";

/** What a package that ships the gateway builds into the probe. */
export interface ProbeMainExtra {
    connectors?: readonly ConnectorModule[];
}

/** What is printed: the runtime's outcome, or, when there was none, a failure with no environment. */
type Line = Pick<ConnectorProbeOutcome, "ok" | "summary" | "ms"> & Partial<ConnectorProbeOutcome>;

const failure = (summary: string): Line => ({ ok: false, summary, ms: 0 });

/** The request: a connector's name, and the environment and cluster to test, each a short string when given. */
function parseRequest(text: string): { connector: string; environment?: string; cluster?: string } | string {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return "The test request was not understood.";
    }
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return "The test request was not understood.";
    const { connector, environment, cluster } = value as Record<string, unknown>;
    const name = (field: unknown) =>
        typeof field === "string" && field !== "" && field.length <= 200 ? field : undefined;
    const named = name(connector);
    if (named === undefined) return "The test request does not name a connection.";
    if (
        (environment !== undefined && name(environment) === undefined) ||
        (cluster !== undefined && name(cluster) === undefined)
    ) {
        return "The test request was not understood.";
    }
    return {
        connector: named,
        ...(name(environment) === undefined ? {} : { environment: name(environment) as string }),
        ...(name(cluster) === undefined ? {} : { cluster: name(cluster) as string }),
    };
}

/** The whole of a stream as text, or undefined when it is longer than `max` bytes. */
async function readAll(stream: AsyncIterable<unknown>, max: number): Promise<string | undefined> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += bytes.length;
        if (size > max) return undefined;
        chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString("utf8");
}

const print = (line: Line): Promise<void> =>
    new Promise((done) => process.stdout.write(`${JSON.stringify(line)}\n`, () => done()));

/** Makes the runtime and takes the connectors that start; one that does not is left out, as the gateway leaves it out. */
function runtimeFor(configDir: string | undefined, connectors: readonly ConnectorModule[]): Runtime {
    const runtime = createRuntime({
        cwd: process.cwd(),
        agentName: PROBE_AGENT,
        ...(configDir === undefined ? {} : { configDir }),
    });
    for (const connector of connectors) {
        try {
            runtime.registerConnector(connector);
        } catch {
            // The test of that connection then says it cannot be tested.
        }
    }
    return runtime;
}

/**
 * Reads one request from standard input, tests the connection, prints one JSON line and returns. The caller ends the
 * process. `argv` holds `--probe` and, as the gateway takes it, `--config-dir`.
 */
export async function runProbeMain(
    argv: readonly string[] = process.argv.slice(2),
    extra: ProbeMainExtra = {},
): Promise<void> {
    let line: Line;
    let runtime: Runtime | undefined;
    try {
        const { values } = parseArgs({
            args: [...argv],
            options: { probe: { type: "boolean" }, "config-dir": { type: "string" } },
        });
        const text = await readAll(process.stdin, MAX_PROBE_REQUEST_BYTES);
        const request = text === undefined ? "The test request is too large." : parseRequest(text);
        if (typeof request === "string") {
            line = failure(request);
        } else {
            runtime = runtimeFor(folderOption(values["config-dir"]), extra.connectors ?? []);
            const { connector, ...target } = request;
            line = await runtime.probe(connector, target);
        }
    } catch {
        // Nothing here says why: a message from below may name a path or a value that was never cleaned.
        line = failure("The test could not run.");
    }
    try {
        await runtime?.stop();
    } catch {
        // The answer is what the person wants; a connector that does not close is left to the process ending.
    }
    await print(line);
}
