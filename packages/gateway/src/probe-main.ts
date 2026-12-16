// `jig-gateway --probe`: tests one saved connection for a person and ends. It is how the workbench's "Test connection"
// button reaches a connector without the CLI loading one: the CLI starts this program, writes one JSON request to its
// standard input and reads one JSON line from its standard output.
//
// The runtime is made as the gateway makes it (the same settings, state folder and records, with the agent name
// "jig-ui"), with the connectors the caller built in and the ones the `connectors` section names, and nothing else: no MCP
// server, no upstream, no sandbox. The test is judged and recorded by `Runtime.probe`. Whatever goes wrong is an answer with `ok: false`: the program always
// prints exactly one line and ends with status 0, and it never prints what the runtime did not clean.
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import { createRuntime, isPolicyKey } from "@clawdbuilder/jig-runtime";
import type { ConnectorProbeOutcome, Runtime } from "@clawdbuilder/jig-runtime";
import { parseArgs } from "node:util";
import { CONNECTORS_SECTION, startConnectors } from "./connectors.ts";
import { folderOption } from "./folder-option.ts";
import { ownStdout } from "./own-stdout.ts";
import { UPSTREAMS_SECTION } from "./upstream-config.ts";

/** The most the request may be: a connector, an environment and a cluster in 4 KiB, and a draft section in 16 KiB. */
export const MAX_PROBE_REQUEST_BYTES = 20_480;
/** The name the records give the workbench as the one who asked. */
export const PROBE_AGENT = "jig-ui";

/** What a package that ships the gateway builds into the probe. */
export interface ProbeMainExtra {
    connectors?: readonly ConnectorModule[];
}

/** What is printed: the runtime's outcome, or, when there was none, a failure with no environment. */
type Line = Pick<ConnectorProbeOutcome, "ok" | "summary" | "ms"> & Partial<ConnectorProbeOutcome>;

const failure = (summary: string): Line => ({ ok: false, summary, ms: 0 });

/** A connector's section as a draft: the person's own section as it would be if saved. Never read from or written to a file. */
interface DraftSection {
    name: string;
    value: Record<string, unknown>;
}

interface Request {
    connector: string;
    environment?: string;
    cluster?: string;
    section?: DraftSection;
}

const SECTION_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The draft section a request carries, or the plain reason it cannot be used. */
function draftOf(raw: unknown): DraftSection | string {
    const NOT_UNDERSTOOD = "The test request was not understood.";
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return NOT_UNDERSTOOD;
    const { name, value } = raw as Record<string, unknown>;
    if (typeof name !== "string" || !SECTION_NAME.test(name)) return NOT_UNDERSTOOD;
    // These two name programs to run, which a request must not choose: they are read from the file only.
    if (name === CONNECTORS_SECTION || name === UPSTREAMS_SECTION) {
        return "The test request's section names programs to run, not a connection.";
    }
    if (isPolicyKey(name)) return "The test request's section is one of Jig's own keys, not a connection.";
    if (typeof value !== "object" || value === null || Array.isArray(value)) return NOT_UNDERSTOOD;
    return { name, value: value as Record<string, unknown> };
}

/**
 * The request: a connector's name, the environment and cluster to test, each a short string when given, and optionally a
 * section to read in place of the person's own, so that a draft can be tested before it is saved.
 */
function parseRequest(text: string): Request | string {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return "The test request was not understood.";
    }
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return "The test request was not understood.";
    const { connector, environment, cluster, section } = value as Record<string, unknown>;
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
    const draft = section === undefined ? undefined : draftOf(section);
    if (typeof draft === "string") return draft;
    return {
        connector: named,
        ...(name(environment) === undefined ? {} : { environment: name(environment) as string }),
        ...(name(cluster) === undefined ? {} : { cluster: name(cluster) as string }),
        ...(draft === undefined ? {} : { section: draft }),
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

function runtimeFor(configDir: string | undefined, section: DraftSection | undefined): Runtime {
    return createRuntime({
        cwd: process.cwd(),
        agentName: PROBE_AGENT,
        ...(configDir === undefined ? {} : { configDir }),
        ...(section === undefined ? {} : { sectionOverrides: { [section.name]: section.value } }),
    });
}

/**
 * Reads one request from standard input, tests the connection, prints one JSON line and returns. The caller ends the
 * process. `argv` holds `--probe` and, as the gateway takes it, `--config-dir`.
 */
export async function runProbeMain(
    argv: readonly string[] = process.argv.slice(2),
    extra: ProbeMainExtra = {},
): Promise<void> {
    const out = ownStdout();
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
            runtime = runtimeFor(folderOption(values["config-dir"]), request.section);
            // A connector that does not start is left out, as the gateway leaves it out: its test says it cannot be tested.
            await startConnectors(runtime, extra.connectors ?? [], () => undefined);
            const { connector, environment, cluster } = request;
            line = await runtime.probe(connector, {
                ...(environment === undefined ? {} : { environment }),
                ...(cluster === undefined ? {} : { cluster }),
            });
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
    await out.line(line);
    out.release();
}
