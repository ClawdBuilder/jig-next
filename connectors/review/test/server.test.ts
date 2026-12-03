// The review server's guard, request by request: the Host, the one-time boot token swapped for a Strict cookie, the cookie
// on every request, the Origin on every write, the security headers on every answer (refusals included), the size limit,
// and the page's files with nothing outside them.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { commentLines } from "../src/format.ts";
import { harness, Page, send } from "./support/harness.ts";
import type { Reply } from "./support/harness.ts";

/** Starts a review and opens its page; `done` closes it, which also ends the waiting call. */
async function opened() {
    const h = harness();
    const waiting = h.call({ action: "start" });
    const address = await h.nextAddress();
    const url = new URL(address);
    const port = Number(url.port);
    const token = url.searchParams.get("k") as string;
    return {
        h,
        address,
        port,
        token,
        boot: `${url.pathname}${url.search}`,
        done: async () => {
            await h.call({ action: "close" });
            return waiting;
        },
    };
}

function secured(reply: Reply): void {
    assert.match(String(reply.headers["content-security-policy"]), /^default-src 'self';.*frame-ancestors 'none'/);
    assert.equal(reply.headers["x-content-type-options"], "nosniff");
    assert.equal(reply.headers["referrer-policy"], "no-referrer");
}

describe("the review server", () => {
    test("listens on 127.0.0.1 only and refuses another Host", async () => {
        const s = await opened();
        const page = await Page.enter(s.address);
        for (const host of ["evil.example", `evil.example:${s.port}`, `localhost:${s.port + 1}`, `[::1]:${s.port}`]) {
            const reply = await send(s.port, "GET", "/api/review", { host, cookie: page.cookie });
            assert.equal(reply.status, 403, host);
            secured(reply);
        }
        assert.equal(
            (await send(s.port, "GET", "/api/review", { host: `127.0.0.1:${s.port}`, cookie: page.cookie })).status,
            200,
        );
        await s.done();
    });

    test("the boot token works once, for a Strict HttpOnly cookie that no address carries", async () => {
        const s = await opened();
        const first = await send(s.port, "GET", s.boot);
        assert.equal(first.status, 200);
        secured(first);
        const cookie = String(first.headers["set-cookie"]);
        assert.match(cookie, new RegExp(`^jig_review_${s.port}=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=/$`));
        assert.ok(!cookie.includes(s.token), "the cookie is not the token");
        // The page moves on by itself, so the Strict cookie is sent on the next request, and the token leaves the address.
        assert.match(first.body, /<meta http-equiv="refresh" content="0;url=\/review\/[0-9A-Za-z-]+\/files">/);
        assert.doesNotMatch(first.body, /k=/);
        const again = await send(s.port, "GET", s.boot);
        assert.equal(again.status, 403, "a used token is refused");
        assert.match(again.body, /already used or has expired/);
        assert.equal(again.headers["set-cookie"], undefined);
        const forged = await send(s.port, "GET", "/review/x/files?k=AAAA");
        assert.equal(forged.status, 403);
        // With the cookie, an old address just moves on, and sets nothing.
        const withCookie = await send(s.port, "GET", s.boot, { cookie: cookie.split(";")[0] as string });
        assert.equal(withCookie.status, 200);
        assert.equal(withCookie.headers["set-cookie"], undefined);
        await s.done();
    });

    test("every request needs the cookie, and every write this server's own Origin", async () => {
        const s = await opened();
        const page = await Page.enter(s.address);
        for (const path of ["/", "/api/review", "/api/reviews", "/api/passkeys", "/api/events", "/assets/x.js"]) {
            const reply = await send(s.port, "GET", path);
            assert.equal(reply.status, 403, path);
            secured(reply);
            const wrong = await send(s.port, "GET", path, { cookie: `jig_review_${s.port}=${"A".repeat(43)}` });
            assert.equal(wrong.status, 403, path);
        }
        const comment = { comments: [{ body: "From another site" }] };
        for (const origin of [undefined, "https://evil.example", `http://localhost:${s.port + 1}`, "null"]) {
            const headers: Record<string, string> = { cookie: page.cookie };
            if (origin !== undefined) headers.origin = origin;
            const reply = await send(s.port, "POST", "/api/comments", headers, comment);
            assert.equal(reply.status, 403, String(origin));
        }
        const patch = await send(s.port, "PATCH", "/api/settings", { cookie: page.cookie }, { theme: "dark" });
        assert.equal(patch.status, 403, "a write with no Origin is refused");
        assert.equal((await page.review()).review.comments.length, 0, "no refused write got through");
        const ok = await send(
            s.port,
            "POST",
            "/api/comments",
            { cookie: page.cookie, origin: `http://127.0.0.1:${s.port}` },
            comment,
        );
        assert.equal(ok.status, 200);
        await s.done();
    });

    test("a comment may cover a range of lines, and only a sane one is kept", async () => {
        const s = await opened();
        const page = await Page.enter(s.address);
        const sent = await page.post("/api/comments", {
            comments: [
                { body: "range", filePath: "src/orders.ts", line: 5, endLine: 7, side: "new" },
                { body: "same line", filePath: "src/orders.ts", line: 5, endLine: 5 },
                { body: "too long", filePath: "src/orders.ts", line: 5, endLine: 5000 },
                { body: "backwards", filePath: "src/orders.ts", line: 5, endLine: 2 },
                { body: "no start", filePath: "src/orders.ts", endLine: 3 },
            ],
        });
        assert.equal(sent.status, 200, sent.body);
        const kept = (await page.review()).review.comments.map(
            ({ body, line, endLine }: { body: string; line?: number; endLine?: number }) => ({ body, line, endLine }),
        );
        assert.deepEqual(kept, [
            { body: "range", line: 5, endLine: 7 },
            { body: "same line", line: 5, endLine: undefined },
            { body: "too long", line: 5, endLine: undefined },
            { body: "backwards", line: 5, endLine: undefined },
            { body: "no start", line: undefined, endLine: undefined },
        ]);
        const range = (await page.review()).review.comments[0];
        assert.ok(range !== undefined);
        assert.match(commentLines(range).join("\n"), /src\/orders\.ts:5-7 \(new\): range/);
        await s.done();
    });

    test("bodies are limited, ids are checked, and only the page's own files are served", async () => {
        const s = await opened();
        const page = await Page.enter(s.address);
        const big = await page.post("/api/comments", "x".repeat(1024 * 1024 + 10));
        assert.equal(big.status, 413);
        secured(big);
        assert.equal((await page.post("/api/comments", "{not json")).status, 400);
        assert.equal((await page.post("/api/approve/options", { diffHash: "nope" })).status, 400);
        assert.equal((await page.get("/api/reviews/..%2F..%2Fpasskeys")).status, 404);
        assert.equal((await page.get("/api/nothing")).status, 404);
        for (const path of [
            "/..%2f..%2fpackage.json",
            "/%2e%2e/%2e%2e/package.json",
            "/assets/..%2F..%2F..%2Fsrc%2Fserver.ts",
        ]) {
            const reply = await page.get(path);
            assert.ok(reply.status === 404 || !reply.body.includes("@clawdbuilder"), path);
            assert.doesNotMatch(reply.body, /createServer|"dependencies"/, path);
        }
        const index = await page.get("/review/some-id/conversation");
        assert.equal(index.status, 200);
        assert.match(String(index.headers["content-type"]), /^text\/html/);
        assert.match(index.body, /<title>Jig code review<\/title>/);
        assert.doesNotMatch(index.body, /data-theme-placeholder|__JIG_THEME_DEFAULT__/);
        assert.match((await page.get("/theme-boot.js")).headers["content-type"] as string, /^text\/javascript/);
        // The page's fonts are files of its own (its policy allows no data: font), and are served as fonts.
        const font = readdirSync(new URL("../web/dist/assets/", import.meta.url)).find((name) =>
            name.endsWith(".woff2"),
        );
        assert.ok(font, "the build holds a font file");
        const served = await page.get(`/assets/${font}`);
        assert.equal(served.status, 200);
        assert.equal(served.headers["content-type"], "font/woff2");
        // The license notices of the bundled packages are part of the page.
        const notices = await page.get("/THIRD-PARTY-NOTICES.txt");
        assert.equal(notices.status, 200);
        assert.match(String(notices.headers["content-type"]), /^text\/plain/);
        assert.match(notices.body, /Apache License[\s\S]*@pierre\/diffs/);
        // The saved theme is put in before first paint.
        assert.equal((await page.write("PATCH", "/api/settings", { theme: "dark", diffView: "unified" })).status, 200);
        assert.match((await page.get("/")).body, /<html lang="en" data-theme="dark">/);
        assert.deepEqual((await page.get("/api/settings")).json(), { diffView: "unified", theme: "dark" });
        await s.done();
    });
});
