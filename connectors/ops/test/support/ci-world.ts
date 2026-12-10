// A harness with a fake CI server behind it, for the tests of the GitLab and Jenkins adapters: the plugin loaded into a
// fake Pi, a catalog entry that names `https://ci.example.test`, and a real server on 127.0.0.1 that answers it (or a
// transport that answers it). The server is closed when the test ends.
import type { TestContext } from "node:test";
import { setupHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";
import { fakeTransport, routeTo, startServer } from "./fake-server.ts";
import type { FakeServer, FakeTransport, Responder } from "./fake-server.ts";
import { withCi, withoutEnvironment } from "./section.ts";
import type { Raw } from "./section.ts";

export interface CiWorld {
    h: Harness;
    server: FakeServer;
    /** The requests the server got, in order. Through a transport: the ones the transport got. */
    requests: FakeServer["requests"];
    /** Runs a ci call for orders-api. */
    call(
        input: Record<string, unknown>,
        options?: Parameters<Harness["ci"]["call"]>[1],
    ): ReturnType<Harness["ci"]["call"]>;
    transport?: FakeTransport;
}

export interface CiWorldOptions {
    /** The `ci` entry of orders-api. */
    ci?: Raw;
    /** The whole `ops` section, instead of the default one with `ci` in it. */
    section?: Raw;
    /** Other settings of the `ops` section. */
    ops?: Raw;
    responder: Responder;
    /** Secret values by reference. */
    secrets?: Record<string, string>;
    /** How long one request may take. Default: long enough that no test waits for it. */
    timeoutMs?: number;
    /** Answer through a transport of this name instead of over the network. */
    transport?: string;
    /** The network, instead of the fake server: for a failure the server cannot make. */
    fetch?: typeof fetch;
}

export async function ciWorld(t: TestContext, options: CiWorldOptions): Promise<CiWorld> {
    const server = await startServer(options.responder);
    t.after(() => server.close());
    const transport = options.transport === undefined ? undefined : fakeTransport(options.responder);
    const h = setupHarness({ fetch: options.fetch ?? routeTo(server), timeoutMs: options.timeoutMs ?? 20_000 });
    t.after(() => h.close());
    // An untagged CI entry of a service with production has its writes classified in production, and refused (B6). The
    // adapter tests are about the CI system, so orders-api has no production here unless a test gives its own section; its
    // writes are then classified in `external` and ask.
    h.configure(
        options.section ?? withoutEnvironment(withCi(options.ci ?? {}, options.ops), "orders-api", "production"),
    );
    for (const [reference, value] of Object.entries(options.secrets ?? {})) h.jig.secrets.set(reference, value);
    if (transport !== undefined && options.transport !== undefined) h.jig.transports.set(options.transport, transport);
    return {
        h,
        server,
        requests: transport === undefined ? server.requests : transport.requests,
        call: (input, callOptions) => h.ci.call({ service: "orders-api", ...input }, callOptions),
        ...(transport === undefined ? {} : { transport }),
    };
}

/** One frame of untrusted text in a result: what it is, its tag, the line that says whose it is, and the lines inside. */
export interface Frame {
    what: string;
    tag: string;
    intro: string;
    lines: string[];
}

/**
 * Every frame in a text, in order. A frame is closed by the end marker with its own tag, so a marker-like line a log
 * holds cannot end it. A frame that is never closed throws.
 */
export function framesOf(text: string): Frame[] {
    const lines = text.split("\n");
    const found: Frame[] = [];
    for (let at = 0; at < lines.length; at++) {
        const begin = /^--- begin untrusted (.+) ([a-z]{8}) ---$/.exec(lines[at] ?? "");
        const [, what, tag] = begin ?? [];
        if (what === undefined || tag === undefined) continue;
        const close = lines.indexOf(`--- end untrusted ${what} ${tag} ---`, at + 1);
        if (close < 0) throw new Error(`the frame of ${what} is never closed`);
        found.push({ what, tag, intro: lines[at - 1] ?? "", lines: lines.slice(at + 1, close) });
        at = close;
    }
    return found;
}

/** The tags of every marker in a text, without repeats: a result that makes one tag has exactly one. */
export function tagsOf(text: string): string[] {
    const tags = [...text.matchAll(/^--- (?:begin|end) untrusted .+ ([a-z]{8}) ---$/gm)].map((match) => match[1] ?? "");
    return [...new Set(tags)];
}
