// The workbench server as a hostile local program sees it: wrong Host, wrong Origin, no token, a used or expired token,
// other methods, a cross-origin preflight. And as the page sees it: the headers, the API and the live stream.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { createServer as createNetServer } from "node:net";
import type { AddressInfo } from "node:net";
import { after, describe, test } from "node:test";
import { startUi, UiFileError } from "../src/index.ts";
import type { UiRevision, UiServer, UiSource, UiTraceQuery } from "../src/index.ts";

interface Reply {
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
    json(): any;
}

interface Ask {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
}

function ask(port: number, { method = "GET", path = "/", headers = {}, body }: Ask): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(
            { host: "127.0.0.1", port, method, path, headers: { host: `localhost:${port}`, ...headers } },
            (res) => {
                let text = "";
                res.setEncoding("utf8");
                res.on("data", (chunk: string) => {
                    text += chunk;
                });
                res.on("end", () =>
                    resolve({
                        status: res.statusCode ?? 0,
                        headers: res.headers,
                        body: text,
                        json: () => JSON.parse(text),
                    }),
                );
            },
        );
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

/** A source whose every answer is recorded, with a revision a test can move. */
function fakeSource() {
    const calls: string[] = [];
    let revision: UiRevision = { tickets: "t1", trace: "r1", status: "s1" };
    let revisionReads = 0;
    const traces: UiTraceQuery[] = [];
    const source: UiSource = {
        overview: () => {
            calls.push("overview");
            return {
                generatedAt: "2026-03-04T05:06:07.000Z",
                configFile: "/x/jig.json",
                configProblems: 0,
                stateDir: "/x/state",
                ticketsDir: "/x/tickets",
                tickets: { active: 1, withWorkflow: 1 },
                holds: 0,
                agents: { detected: 0, names: [] },
                today: { date: "2026-03-04", calls: 0, decisions: 0, blocked: 0, errors: 0, turns: 0 },
            };
        },
        tickets: () => ({ ticketsDir: "/x/tickets", tickets: [], holds: [] }),
        ticketFile: (key, name) => {
            if (name === "missing.md") throw new UiFileError(404, "No such file.");
            if (name === "boom.md") throw new Error("a secret path /home/someone/x");
            return { name, content: `# ${key}`, size: 3, updatedAt: "2026-03-04T05:06:07.000Z" };
        },
        trace: (query) => {
            traces.push(query);
            return {
                days: query.days,
                summary: {
                    total: 0,
                    calls: 0,
                    decisions: 0,
                    blocked: 0,
                    errors: 0,
                    turns: 0,
                    settings: 0,
                    agents: {},
                    durationMs: { p50: null, p95: null },
                },
                records: [],
                skippedFiles: [],
                skippedLines: 0,
            };
        },
        status: (options) => {
            calls.push(`status:${options?.refresh === true}`);
            return {} as never;
        },
        revision: () => {
            revisionReads++;
            return revision;
        },
    };
    return {
        source,
        calls,
        traces,
        move: (change: Partial<UiRevision>) => {
            revision = { ...revision, ...change };
        },
        revisionReads: () => revisionReads,
    };
}

const servers: UiServer[] = [];
after(async () => {
    for (const server of servers.splice(0)) await server.close();
});

async function started(options: { now?: () => number; pollMs?: number } = {}) {
    const fake = fakeSource();
    const server = await startUi({
        source: fake.source,
        pollMs: options.pollMs ?? 25,
        ...(options.now === undefined ? {} : { now: options.now }),
    });
    servers.push(server);
    return { ...fake, server, port: server.port };
}

const bootOf = (url: string): string => {
    const match = /^http:\/\/localhost:\d+\/#t=([A-Za-z0-9_-]{43})$/.exec(url);
    assert.ok(match, url);
    return match[1] as string;
};

const exchange = (port: number, token: string, headers: Record<string, string> = {}) =>
    ask(port, {
        method: "POST",
        path: "/api/session",
        headers: { origin: `http://localhost:${port}`, "content-type": "application/json", ...headers },
        body: JSON.stringify({ token }),
    });

async function session(port: number, url: string): Promise<string> {
    const reply = await exchange(port, bootOf(url));
    assert.equal(reply.status, 200, reply.body);
    const { token } = reply.json();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    return token;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe("starting", () => {
    test("listens on 127.0.0.1 and an ephemeral port, and gives a boot address with a fragment token", async () => {
        const { server } = await started();
        assert.ok(server.port > 0);
        assert.equal(server.origin, `http://localhost:${server.port}`);
        bootOf(server.url);
        assert.notEqual(bootOf(server.bootUrl()), bootOf(server.url));
        assert.equal(await server.opened, false);
    });

    test("opens the browser through the opener it is given, only when asked", async () => {
        const opened: string[] = [];
        const fake = fakeSource();
        const server = await startUi({
            source: fake.source,
            open: true,
            opener: async (url) => (opened.push(url), true),
        });
        servers.push(server);
        assert.equal(await server.opened, true);
        assert.deepEqual(opened, [server.url]);
        const failing = await startUi({
            source: fake.source,
            open: true,
            opener: async () => {
                throw new Error("no browser");
            },
        });
        servers.push(failing);
        assert.equal(await failing.opened, false);
    });
});

describe("the port", () => {
    /** A port that was free a moment ago. */
    async function freePort(): Promise<number> {
        const probe = createNetServer();
        await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
        const { port } = probe.address() as AddressInfo;
        await new Promise<void>((resolve) => probe.close(() => resolve()));
        return port;
    }

    test("is the one asked for, in the origin and the boot address, and the server answers there", async () => {
        const port = await freePort();
        const server = await startUi({ source: fakeSource().source, port });
        servers.push(server);
        assert.equal(server.port, port);
        assert.equal(server.origin, `http://localhost:${port}`);
        assert.ok(server.url.startsWith(`http://localhost:${port}/#t=`));
        assert.equal((await ask(port, { path: "/api/meta" })).status, 401);
    });

    test("that is taken makes startUi reject, and never moves to another", async () => {
        const holder = createNetServer();
        await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", () => resolve()));
        const { port } = holder.address() as AddressInfo;
        try {
            await assert.rejects(startUi({ source: fakeSource().source, port }), { code: "EADDRINUSE" });
        } finally {
            await new Promise<void>((resolve) => holder.close(() => resolve()));
        }
    });

    test("must be a whole number from 0 to 65535", async () => {
        for (const port of [-1, 65_536, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            await assert.rejects(startUi({ source: fakeSource().source, port }), RangeError, String(port));
        }
    });
});

describe("the boot token", () => {
    test("is swapped once for a session, and never again", async () => {
        const { server, port } = await started();
        const token = bootOf(server.url);
        assert.equal((await exchange(port, token)).status, 200);
        const again = await exchange(port, token);
        assert.equal(again.status, 403);
        assert.match(again.json().error, /already used or has expired/);
    });

    test("expires after five minutes", async () => {
        let now = 1_000_000;
        const { server, port } = await started({ now: () => now });
        now += 5 * 60 * 1000 + 1;
        assert.equal((await exchange(port, bootOf(server.url))).status, 403);
        const fresh = server.bootUrl();
        now += 4 * 60 * 1000;
        assert.equal((await exchange(port, bootOf(fresh))).status, 200);
    });

    test("is refused from another origin, with another Host, or not as JSON", async () => {
        const { server, port } = await started();
        const token = bootOf(server.url);
        for (const origin of ["http://localhost:1", `http://127.0.0.1:${port}`, "http://evil.example", "null"]) {
            assert.equal((await exchange(port, token, { origin })).status, 403, origin);
        }
        const noOrigin = await ask(port, {
            method: "POST",
            path: "/api/session",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ token }),
        });
        assert.equal(noOrigin.status, 403);
        assert.equal((await exchange(port, token, { host: `127.0.0.1:${port}` })).status, 403);
        assert.equal((await exchange(port, token, { "content-type": "text/plain" })).status, 415);
        const huge = await ask(port, {
            method: "POST",
            path: "/api/session",
            headers: { origin: `http://localhost:${port}`, "content-type": "application/json" },
            body: JSON.stringify({ token: "x".repeat(10_000) }),
        });
        assert.equal(huge.status, 413);
        // None of those spent the token.
        assert.equal((await exchange(port, token)).status, 200);
    });

    test("a wrong token is refused without telling anything", async () => {
        const { port } = await started();
        for (const token of ["A".repeat(43), "short", ""]) {
            const reply = await exchange(port, token);
            assert.equal(reply.status, 403);
            assert.equal(reply.json().token, undefined);
        }
    });
});

describe("every request", () => {
    test("needs the exact Host localhost:<port>", async () => {
        const { server, port } = await started();
        const token = await session(port, server.url);
        for (const host of [
            `127.0.0.1:${port}`,
            "localhost",
            `localhost:${port + 1}`,
            `evil.example:${port}`,
            `LOCALHOST:${port}`,
        ]) {
            assert.equal(
                (await ask(port, { path: "/api/overview", headers: { host, ...bearer(token) } })).status,
                403,
                host,
            );
            assert.equal((await ask(port, { path: "/", headers: { host } })).status, 403, host);
        }
    });

    test("to the API needs a live bearer session", async () => {
        const { server, port, calls } = await started();
        const token = await session(port, server.url);
        const tries: Record<string, string>[] = [
            {},
            { authorization: "Bearer " },
            bearer("A".repeat(43)),
            { authorization: token },
            { authorization: `Basic ${token}` },
            { cookie: `session=${token}` },
        ];
        for (const headers of tries) {
            const reply = await ask(port, { path: "/api/overview", headers });
            assert.equal(reply.status, 401, JSON.stringify(headers));
        }
        assert.deepEqual(calls, []);
        assert.equal((await ask(port, { path: "/api/overview", headers: bearer(token) })).status, 200);
        assert.deepEqual(calls, ["overview"]);
    });

    test("that is not a GET is 405, except the session exchange; a preflight gets no CORS header", async () => {
        const { server, port } = await started();
        const token = await session(port, server.url);
        for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
            for (const path of ["/", "/api/overview", "/api/status", "/api/events"]) {
                const reply = await ask(port, {
                    method,
                    path,
                    headers: {
                        ...bearer(token),
                        origin: `http://localhost:${port}`,
                        "access-control-request-method": "GET",
                    },
                });
                assert.equal(reply.status, 405, `${method} ${path}`);
                assert.equal(reply.headers.allow, "GET");
                assert.equal(reply.headers["access-control-allow-origin"], undefined);
            }
        }
    });

    test("has one more route that is not a GET, POST /api/approvals/answer, which says so in Allow; every other path still says GET", async () => {
        const { server, port } = await started();
        const token = await session(port, server.url);
        for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
            const reply = await ask(port, { method, path: "/api/approvals/answer", headers: bearer(token) });
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.allow, "POST");
        }
        for (const path of ["/api/approvals", "/api/approvals/", "/api/approvals/answer/x", "/api/session/x"]) {
            const reply = await ask(port, { method: "POST", path, headers: bearer(token) });
            assert.equal(reply.status, 405, path);
            assert.equal(reply.headers.allow, "GET", path);
        }
    });

    test("answers the approval routes with 404 when the host gave no approvals, after the session check", async () => {
        const { server, port } = await started();
        const token = await session(port, server.url);
        assert.equal((await ask(port, { path: "/api/approvals" })).status, 401);
        assert.equal((await ask(port, { path: "/api/approvals", headers: bearer(token) })).status, 404);
        const answer = await ask(port, {
            method: "POST",
            path: "/api/approvals/answer",
            headers: { origin: `http://localhost:${port}`, "content-type": "application/json", ...bearer(token) },
            body: JSON.stringify({ id: "6f1c1c8e-2a4d-4a39-9d62-5f4f7b1d9a10", choice: "decline" }),
        });
        assert.equal(answer.status, 404);
    });

    test("carries the security headers, frame-ancestors 'none' among them", async () => {
        const { server, port } = await started();
        const token = await session(port, server.url);
        for (const reply of [
            await ask(port, { path: "/" }),
            await ask(port, { path: "/api/overview", headers: bearer(token) }),
            await ask(port, { path: "/api/overview" }),
            await ask(port, { method: "DELETE", path: "/" }),
            await ask(port, { path: "/", headers: { host: "evil.example" } }),
        ]) {
            const csp = String(reply.headers["content-security-policy"]);
            assert.equal(
                csp,
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            );
            assert.equal(reply.headers["x-content-type-options"], "nosniff");
            assert.equal(reply.headers["referrer-policy"], "no-referrer");
            assert.equal(reply.headers["cache-control"], "no-store");
            assert.equal(reply.headers["set-cookie"], undefined);
            assert.equal(reply.headers["access-control-allow-origin"], undefined);
        }
    });
});

describe("the API", () => {
    test("serves each file of the built page with its own type", async () => {
        const { port } = await started();
        const assets = readdirSync(new URL("../web/dist/assets", import.meta.url));
        const types: Record<string, RegExp> = {
            ".js": /^text\/javascript/,
            ".css": /^text\/css/,
            ".woff2": /^font\/woff2$/,
        };
        for (const [extension, type] of Object.entries(types)) {
            const name = assets.find((file) => file.endsWith(extension));
            assert.ok(name, `the build has a ${extension} file`);
            const reply = await ask(port, { path: `/assets/${name}` });
            assert.equal(reply.status, 200);
            assert.match(String(reply.headers["content-type"]), type, name);
        }
    });

    test("serves the page without a token, and the API only with one", async () => {
        const { server, port } = await started();
        const page = await ask(port, { path: "/" });
        assert.equal(page.status, 200);
        assert.match(String(page.headers["content-type"]), /text\/html/);
        assert.match(page.body, /<div id="root"><\/div>/);
        assert.equal((await ask(port, { path: "/tickets" })).status, 200);
        assert.equal((await ask(port, { path: "/theme-boot.js" })).status, 200);
        assert.equal((await ask(port, { path: "/assets/nope.js" })).status, 404);
        for (const path of [
            "/../package.json",
            "/%2e%2e/package.json",
            "/assets/..%2f..%2fpackage.json",
            "/index.html",
        ]) {
            const reply = await ask(port, { path });
            assert.doesNotMatch(reply.body, /"name"/, path);
        }
        assert.equal((await ask(port, { path: "/../package.json" })).status, 404);
        const token = await session(port, server.url);
        assert.equal((await ask(port, { path: "/api/nope", headers: bearer(token) })).status, 404);
        const meta = (await ask(port, { path: "/api/meta", headers: bearer(token) })).json();
        assert.match(meta.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
        assert.equal(meta.runs, false, "a source with no runs says so");
        assert.deepEqual(meta.connections, { edit: false, testDraft: false, explain: false });
    });

    test("checks a ticket file's key and name before the source sees them", async () => {
        const { server, port } = await started();
        const token = await session(port, server.url);
        const file = (query: string) => ask(port, { path: `/api/ticket-file?${query}`, headers: bearer(token) });
        const good = await file("key=ORDERS-12&name=plan.md");
        assert.deepEqual([good.status, good.json().content], [200, "# ORDERS-12"]);
        for (const query of [
            "key=..&name=plan.md",
            "key=ORDERS-12&name=../x.md",
            "key=ORDERS-12&name=x.json",
            "name=plan.md",
            "key=ORDERS-12",
        ]) {
            assert.equal((await file(query)).status, 400, query);
        }
        assert.equal((await file("key=ORDERS-12&name=missing.md")).status, 404);
        const failed = await file("key=ORDERS-12&name=boom.md");
        assert.equal(failed.status, 500);
        assert.doesNotMatch(failed.body, /someone/);
    });

    test("checks the trace filters", async () => {
        const { server, port, traces } = await started();
        const token = await session(port, server.url);
        const trace = (query: string) => ask(port, { path: `/api/trace?${query}`, headers: bearer(token) });
        assert.equal((await trace("")).status, 200);
        assert.equal(
            (await trace("days=7&limit=50&kind=call&agent=claude-code&session=s1&blocked=1&q=git%20push")).status,
            200,
        );
        assert.deepEqual(traces, [
            { days: 1, limit: 200 },
            {
                days: 7,
                limit: 50,
                kind: "call",
                agent: "claude-code",
                session: "s1",
                search: "git push",
                onlyBlocked: true,
            },
        ]);
        for (const query of [
            "days=0",
            "days=366",
            "days=1.5",
            "limit=0",
            "limit=2001",
            "kind=other",
            `agent=${"x".repeat(201)}`,
            "q=a%0Ab",
        ]) {
            assert.equal((await trace(query)).status, 400, query);
        }
    });

    test("asks the source to look again only on refresh=1", async () => {
        const { server, port, calls } = await started();
        const token = await session(port, server.url);
        await ask(port, { path: "/api/status", headers: bearer(token) });
        await ask(port, { path: "/api/status?refresh=1", headers: bearer(token) });
        assert.deepEqual(calls, ["status:false", "status:true"]);
    });
});

/** Opens the event stream and gathers what it says. */
function stream(port: number, token: string) {
    let text = "";
    let response: IncomingMessage | undefined;
    const req = httpRequest(
        { host: "127.0.0.1", port, path: "/api/events", headers: { host: `localhost:${port}`, ...bearer(token) } },
        (res) => {
            response = res;
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
                text += chunk;
            });
        },
    );
    req.on("error", () => undefined);
    req.end();
    return {
        text: () => text,
        status: () => response?.statusCode,
        headers: () => response?.headers,
        stop: () => req.destroy(),
    };
}

async function until(check: () => boolean, what: string, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

describe("the live stream", () => {
    test("needs a session", async () => {
        const { port } = await started();
        assert.equal((await ask(port, { path: "/api/events" })).status, 401);
    });

    test("polls only while a page listens, names the sections that changed, and stops when the last one leaves", async () => {
        const { server, port, move, revisionReads } = await started({ pollMs: 20 });
        const token = await session(port, server.url);
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(revisionReads(), 0, "no page, no poll");
        assert.equal(server.polling(), false);

        const page = stream(port, token);
        await until(() => page.text().includes("event: connected"), "connected");
        assert.equal(page.status(), 200);
        assert.match(String(page.headers()?.["content-type"]), /^text\/event-stream/);
        assert.equal(server.listeners(), 1);
        assert.equal(server.polling(), true);
        await until(() => revisionReads() >= 2, "a poll");

        move({ trace: "r2" });
        await until(() => page.text().includes("event: update"), "an update");
        assert.match(page.text(), /event: update\ndata: \{"sections":\["trace"\]\}\n\n/);
        move({ tickets: "t2", status: "s2" });
        await until(() => page.text().includes('"sections":["tickets","status"]'), "a second update");

        const second = stream(port, token);
        await until(() => server.listeners() === 2, "a second page");
        page.stop();
        await until(() => server.listeners() === 1, "one page left");
        assert.equal(server.polling(), true);
        second.stop();
        await until(() => server.listeners() === 0, "no page left");
        assert.equal(server.polling(), false);
        const reads = revisionReads();
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(revisionReads(), reads, "the poll stopped");
    });

    test("ends every stream when the server closes", async () => {
        const fake = fakeSource();
        const server = await startUi({ source: fake.source, pollMs: 20 });
        const reply = await exchange(server.port, bootOf(server.url));
        const page = stream(server.port, reply.json().token);
        await until(() => page.text().includes("event: connected"), "connected");
        await server.close();
        assert.equal(server.listeners(), 0);
        assert.equal(server.polling(), false);
        await assert.rejects(ask(server.port, { path: "/" }));
    });
});
