// The workbench's "Test connection", for the `UiSource`. The CLI does not load a connector (`jig ui` must stay light, and a
// connector brings its network and drivers), so the test runs in Jig's own gateway program: this starts it with
// `--probe`, writes one small JSON request to its standard input and reads one JSON line from its standard output. The
// program judges the test as a read, records it and cleans what it prints; this only maps the card's id to a connector,
// bounds the wait, and checks what came back before the page sees it. It never passes on the program's own error output,
// which nothing cleaned.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GATEWAY_BUNDLE } from "@clawdbuilder/jig-opencode";
import type { UiConnectionTest } from "@clawdbuilder/jig-ui";
import { bundledOpenCodeDir } from "./adapters.ts";
import type { CliContext } from "./context.ts";

/** The gateway's own limit is 20 seconds; this is the backstop for a program that does not start or does not end. */
export const CONNECTION_TEST_TIMEOUT_MS = 30_000;
/** The program prints one short line; anything much longer is not from it. */
const MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_TEXT = 500;

/** The gateway bundle: beside the bundled CLI, else the OpenCode adapter's build in a checkout. Undefined when there is none. */
export function gatewayEntry(from: string = import.meta.url): string | undefined {
    const bundled = bundledOpenCodeDir(from);
    const here = path.dirname(fileURLToPath(from));
    const candidate = path.join(
        bundled ?? path.join(here, "..", "..", "..", "adapters", "opencode", "dist"),
        GATEWAY_BUNDLE,
    );
    return existsSync(candidate) ? candidate : undefined;
}

/** What to ask the gateway for the id of a card (the page's ids: `jira`, `mongo:<environment>`, `logs`). */
export function requestFor(id: string): { connector: string; environment?: string } | undefined {
    if (id === "jira" || id === "logs") return { connector: id };
    const mongo = /^mongo:([A-Za-z0-9_.-]{1,64})$/.exec(id);
    return mongo === null ? undefined : { connector: "mongo", environment: mongo[1] as string };
}

const text = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() !== "" ? value.slice(0, MAX_TEXT) : undefined;

/** The program's last line as a result, or undefined when it is not one. */
function parseLine(output: string, at: string): UiConnectionTest | undefined {
    const last = output
        .split("\n")
        .filter((line) => line.trim() !== "")
        .at(-1);
    if (last === undefined) return undefined;
    let value: unknown;
    try {
        value = JSON.parse(last);
    } catch {
        return undefined;
    }
    if (typeof value !== "object" || value === null) return undefined;
    const { ok, summary, detail, environment, ms } = value as Record<string, unknown>;
    const said = text(summary);
    if (typeof ok !== "boolean" || said === undefined) return undefined;
    const more = text(detail);
    const where = text(environment);
    return {
        ok,
        summary: said,
        ...(more === undefined ? {} : { detail: more }),
        ...(where === undefined ? {} : { environment: where }),
        ...(typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? { ms: Math.round(ms) } : {}),
        at,
    };
}

export interface ConnectionTestOptions {
    /** Default: the context's `gatewayEntry`, else the one `gatewayEntry()` finds. */
    entry?: string;
    /** Where to look when there is none given. For tests. */
    find?: () => string | undefined;
    /** Default: 30 seconds. */
    timeoutMs?: number;
}

/** What the program is asked: a connector and where to test it, and, for a draft, the section to read as the person's own. */
export interface ProbeRequest {
    connector: string;
    environment?: string;
    section?: { name: string; value: unknown };
}

/** The most the program takes on its standard input (its own limit, written again). */
const MAX_REQUEST_BYTES = 20_480;

/** Tests the connection a card names. It never rejects: whatever goes wrong is `ok: false` with a plain line. */
export async function testConnection(
    ctx: CliContext,
    id: string,
    options: ConnectionTestOptions = {},
): Promise<UiConnectionTest> {
    const request = requestFor(id);
    if (request === undefined) {
        return { ok: false, summary: "This connection cannot be tested yet.", at: ctx.now().toISOString() };
    }
    return probeWith(ctx, request, options);
}

/**
 * Starts the gateway program with `--probe`, gives it one request and returns its one line. It never rejects. A request
 * with a `section` is a draft: the program reads that section in place of the person's own, and nothing is written.
 */
export async function probeWith(
    ctx: CliContext,
    request: ProbeRequest,
    options: ConnectionTestOptions = {},
): Promise<UiConnectionTest> {
    const fail = (summary: string): UiConnectionTest => ({ ok: false, summary, at: ctx.now().toISOString() });
    const body = JSON.stringify(request);
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) {
        return fail("This connection's settings are too large to test here.");
    }
    const entry = options.entry ?? ctx.gatewayEntry ?? (options.find ?? gatewayEntry)();
    if (entry === undefined)
        return fail("This install has no gateway program to test with, so it cannot test connections.");
    const timeoutMs = options.timeoutMs ?? CONNECTION_TEST_TIMEOUT_MS;
    return new Promise<UiConnectionTest>((resolve) => {
        let output = "";
        let size = 0;
        let settled = false;
        const finish = (result: UiConnectionTest): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const child = spawn(process.execPath, [entry, "--probe", "--config-dir", ctx.configDir], {
            cwd: ctx.cwd,
            env: ctx.env,
            // Its error output is dropped: only the line it cleaned is shown.
            stdio: ["pipe", "pipe", "ignore"],
            windowsHide: true,
        });
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
            finish(fail(`No answer within ${seconds} second${seconds === 1 ? "" : "s"}.`));
        }, timeoutMs);
        child.on("error", () => finish(fail("The test could not run.")));
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
            size += Buffer.byteLength(chunk);
            if (size > MAX_OUTPUT_BYTES) {
                child.kill("SIGKILL");
                finish(fail("The test could not run."));
                return;
            }
            output += chunk;
        });
        child.on("close", () => finish(parseLine(output, ctx.now().toISOString()) ?? fail("The test could not run.")));
        // A program that ends before it reads the request closes the pipe: the exit says so.
        child.stdin.on("error", () => undefined);
        child.stdin.end(body);
    });
}
