// The preview server: what a page shows, what an answer must carry, that it is taken once and runs out, and that a bare
// import of the runtime loads neither `node:http` nor `marked`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import path from "node:path";
import { after, describe, test } from "node:test";
import { createPreviewServer, renderPreviewPage } from "@clawdbuilder/jig-runtime";
import type { PreviewSession } from "@clawdbuilder/jig-runtime";

interface Reply {
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
}

/** A request with exactly the headers given, `Origin` and `Host` included. */
function call(url: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const sent = request(url, { method, headers, agent: false }, (response) => {
            let text = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => (text += chunk));
            response.on("end", () =>
                resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }),
            );
        });
        sent.on("error", reject);
        sent.end(body);
    });
}

const server = createPreviewServer();
after(() => server.close());

const preview = {
    summary: "restart orders-api in staging",
    body: "## Plan\n\n<script>no()</script>",
    format: "markdown",
} as const;
const open = (allowSession = true, ttlMs?: number) =>
    server.open({
        preview,
        header: "orders · restart · staging · write",
        approval: { allowSession },
        ...(ttlMs === undefined ? {} : { ttlMs }),
    });

const csrfOf = (html: string): string => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
const originOf = (page: PreviewSession): string => new URL(page.url).origin;
const answerUrl = (page: PreviewSession): string => page.url.replace("/p/", "/answer/");

interface Click {
    origin?: string | null;
    csrf?: string;
    type?: string;
}

/** What a browser sends for a click, with the parts a test wants to get wrong. */
async function click(page: PreviewSession, decision: string, change: Click = {}): Promise<Reply> {
    const csrf = change.csrf ?? csrfOf((await call(page.url, "GET")).body);
    const origin = change.origin === undefined ? originOf(page) : change.origin;
    return post(page, new URLSearchParams({ csrf, decision }).toString(), origin, change.type);
}

function post(page: PreviewSession, body: string, origin: string | null, type?: string): Promise<Reply> {
    const headers = {
        "content-type": type ?? "application/x-www-form-urlencoded",
        ...(origin === null ? {} : { origin }),
    };
    return call(answerUrl(page), "POST", headers, body);
}

/** Whether the wait is still open. */
async function pending(page: PreviewSession): Promise<boolean> {
    const open = Symbol("open");
    const first = await Promise.race([
        page.waitForAnswer(),
        new Promise((resolve) => setTimeout(() => resolve(open), 20)),
    ]);
    return first === open;
}

describe("the page", () => {
    test("is served on loopback, blocks scripts and requests, and holds a plain form", async () => {
        const page = await open();
        assert.match(page.url, /^http:\/\/127\.0\.0\.1:\d+\/p\/[A-Za-z0-9_-]{43}$/);
        const reply = await call(page.url, "GET");
        assert.equal(reply.status, 200);
        const policy = String(reply.headers["content-security-policy"]);
        assert.match(policy, /default-src 'none'/);
        assert.match(policy, /form-action 'self'/);
        assert.match(policy, /frame-ancestors 'none'/);
        assert.doesNotMatch(policy, /script-src/);
        // Under `no-referrer` a browser would post the form with `Origin: null`.
        assert.equal(reply.headers["referrer-policy"], "same-origin");
        assert.match(reply.body, new RegExp(`<form method="POST" action="${new URL(answerUrl(page)).pathname}">`));
        for (const label of ["Go ahead", "Allow for this session", "Decline"]) assert.ok(reply.body.includes(label));
        assert.match(reply.body, /<h2>Plan<\/h2>/);
        assert.doesNotMatch(reply.body, /<script/);
        page.close();
        assert.equal((await call(page.url, "GET")).status, 404);
    });

    test("with no approval only shows, sends no referrer and takes no answer", async () => {
        const page = await server.open({ preview, header: "look" });
        const reply = await call(page.url, "GET");
        assert.equal(reply.headers["referrer-policy"], "no-referrer");
        assert.match(String(reply.headers["content-security-policy"]), /form-action 'none'/);
        assert.doesNotMatch(reply.body, /<form/);
        assert.equal((await click(page, "allow", { csrf: "x" })).status, 404);
        page.close();
    });

    test("lets a tool's own HTML neither add a form nor restyle the buttons", async () => {
        const html =
            '<fo<meta>rm action="https://evil.example.com"><style>button{display:none}</style><div/style="position:fixed">hi</div>';
        const made = await renderPreviewPage(
            { summary: "s", html },
            { header: "h", form: { action: "/answer/k", csrf: "t", allowSession: false } },
        );
        assert.equal(made.match(/<form/g)?.length, 1);
        assert.equal(made.match(/<style>/g)?.length, 1);
        assert.doesNotMatch(made, /position:fixed|display:none/);
        assert.doesNotMatch(made, /Allow for this session/);
        assert.ok(made.indexOf("</form>") < made.indexOf("hi</div>"), "the buttons come before the tool's text");
    });

    test("answers 404 for an unknown key or path, 403 for another Host and 405 for another method", async () => {
        const page = await open();
        const unknown = `${originOf(page)}/p/${"a".repeat(43)}`;
        assert.equal((await call(unknown, "GET")).status, 404);
        assert.equal((await call(`${originOf(page)}/`, "GET")).status, 404);
        assert.equal((await call(page.url, "GET", { host: "evil.example.com" })).status, 403);
        assert.equal((await call(page.url, "POST", { origin: originOf(page) })).status, 405);
        assert.equal((await call(answerUrl(page), "GET")).status, 405);
        page.close();
    });
});

describe("an answer", () => {
    for (const decision of ["allow", "allow-session", "decline"] as const) {
        test(`"${decision}" resolves the wait`, async () => {
            const page = await open();
            const waiting = page.waitForAnswer();
            assert.equal((await click(page, decision)).status, 200);
            assert.deepEqual(await waiting, { decision });
        });
    }

    test("needs this server's own Origin", async () => {
        const page = await open();
        const csrf = csrfOf((await call(page.url, "GET")).body);
        const { port } = new URL(page.url);
        for (const origin of [null, "null", `http://localhost:${port}`, "https://evil.example.com"]) {
            assert.equal((await click(page, "allow", { csrf, origin })).status, 403, String(origin));
        }
        assert.ok(await pending(page));
        page.close();
    });

    test("needs this page's own token, as a form", async () => {
        const page = await open();
        const other = await open();
        const stolen = csrfOf((await call(other.url, "GET")).body);
        for (const csrf of ["", "wrong", stolen]) {
            assert.equal((await click(page, "allow", { csrf })).status, 403);
        }
        assert.equal((await click(page, "allow", { type: "text/plain" })).status, 415);
        assert.equal((await post(page, "x".repeat(10_000), originOf(page))).status, 413);
        assert.ok(await pending(page));
        page.close();
        other.close();
    });

    test("must be one that was offered", async () => {
        const page = await open(false);
        assert.equal((await click(page, "allow-session")).status, 400);
        assert.equal((await click(page, "yes")).status, 400);
        assert.ok(await pending(page));
        page.close();
    });

    test("is taken once, also when two arrive together", async () => {
        const page = await open();
        const csrf = csrfOf((await call(page.url, "GET")).body);
        const both = await Promise.all([click(page, "decline", { csrf }), click(page, "allow", { csrf })]);
        assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 409]);
        const first = await page.waitForAnswer();
        assert.equal((await click(page, "allow", { csrf })).status, 409);
        assert.deepEqual(await page.waitForAnswer(), first);
        assert.doesNotMatch((await call(page.url, "GET")).body, /<form/);
    });

    test("runs out: the wait says expired, a late click gets 410 and the page is gone", async () => {
        const page = await open(true, 150);
        const csrf = csrfOf((await call(page.url, "GET")).body);
        assert.deepEqual(await page.waitForAnswer(), { decision: "expired" });
        assert.equal((await click(page, "allow", { csrf })).status, 410);
        assert.equal((await call(page.url, "GET")).status, 404);
        assert.deepEqual(await page.waitForAnswer(), { decision: "expired" });
    });

    test("is refused after the wait is aborted, the page is cancelled or the server is closed", async () => {
        const aborted = await open();
        const csrf = csrfOf((await call(aborted.url, "GET")).body);
        const controller = new AbortController();
        const waiting = aborted.waitForAnswer(controller.signal);
        controller.abort();
        assert.deepEqual(await waiting, { decision: "dismissed" });
        assert.equal((await click(aborted, "allow", { csrf })).status, 410);

        const cancelled = await open();
        cancelled.cancel();
        assert.deepEqual(await cancelled.waitForAnswer(), { decision: "dismissed" });

        const own = createPreviewServer();
        const left = await own.open({ preview, header: "h", approval: { allowSession: true } });
        await own.close();
        await own.close();
        assert.deepEqual(await left.waitForAnswer(), { decision: "dismissed" });
        await assert.rejects(call(left.url, "GET"));
    });
});

test("a bare import and an idle runtime load neither node:http nor marked", () => {
    const probe = `
        import { registerHooks } from "node:module";
        const seen = [];
        registerHooks({ resolve(specifier, context, next) {
            if (/^(?:node:)?https?$|^marked$/.test(specifier)) seen.push(specifier);
            return next(specifier, context);
        } });
        const jig = await import("@clawdbuilder/jig-runtime");
        const runtime = jig.createRuntime({ cwd: process.cwd(), configDir: "unused", stateDir: "unused", env: {} });
        const cold = [...seen];
        await runtime.previews.open({ preview: { summary: "s" }, header: "h" });
        const served = [...seen];
        await jig.renderPreviewPage({ summary: "s", body: "# t", format: "markdown" }, { header: "h" });
        await runtime.stop();
        console.log(JSON.stringify({ cold, served, rendered: seen }));
    `;
    const ran = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
        cwd: path.resolve(import.meta.dirname, "../../.."),
        encoding: "utf8",
        timeout: 60_000,
    });
    assert.equal(ran.status, 0, ran.stderr);
    assert.deepEqual(JSON.parse(ran.stdout), {
        cold: [],
        served: ["node:http"],
        rendered: ["node:http", "marked"],
    });
});
