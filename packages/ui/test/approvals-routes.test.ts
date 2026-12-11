// The approval routes as a hostile local program and as the page see them: who may ask, who may answer, what an answer
// must look like, and what the server leaves behind when it stops.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { startUi } from "../src/index.ts";
import {
    ask,
    assertionOf,
    bearer,
    idleSource,
    putPasskeys,
    putQuestion,
    questionFor,
    startedWith,
    stateFolder,
    stream,
    until,
} from "./support.ts";

const ANSWER = "/api/approvals/answer";

async function benchWithQuestion(patch: Parameters<typeof questionFor>[1] = {}) {
    const stateDir = stateFolder();
    const bench = await startedWith({ stateDir });
    const question = questionFor(bench.origin, patch);
    putQuestion(stateDir, question);
    return { ...bench, stateDir, question };
}

const answer = (
    port: number,
    token: string | undefined,
    body: unknown,
    headers: Record<string, string> = { origin: `http://localhost:${port}`, "content-type": "application/json" },
) =>
    ask(port, {
        method: "POST",
        path: ANSWER,
        headers: { ...headers, ...(token === undefined ? {} : bearer(token)) },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });

const goAhead = (id: string) => ({ id, choice: "allow", assertion: assertionOf() });

describe("GET /api/approvals", () => {
    test("needs the bearer session, like the other GETs", async () => {
        const { port, token } = await startedWith({ stateDir: stateFolder() });
        for (const headers of [{}, { authorization: "Bearer " }, bearer("A".repeat(43)), { authorization: token }]) {
            assert.equal((await ask(port, { path: "/api/approvals", headers })).status, 401, JSON.stringify(headers));
        }
        assert.equal(
            (await ask(port, { path: "/api/approvals", headers: { ...bearer(token), host: "evil.example" } })).status,
            403,
        );
        const reply = await ask(port, { path: "/api/approvals", headers: bearer(token) });
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.json(), { questions: [], passkeys: 0 });
    });

    test("lists the questions that wait and how many passkeys are registered", async () => {
        const { port, token, stateDir, question } = await benchWithQuestion();
        putPasskeys(stateDir, [{ credentialId: "a", confirmedAt: "2026-03-04T05:06:07.000Z" }]);
        const reply = await ask(port, { path: "/api/approvals", headers: bearer(token) });
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.json(), { questions: [question], passkeys: 1 });
    });

    test("has no other method: 405 with Allow: GET", async () => {
        const { port, token } = await startedWith({ stateDir: stateFolder() });
        for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
            const reply = await ask(port, {
                method,
                path: "/api/approvals",
                headers: { ...bearer(token), origin: `http://localhost:${port}` },
            });
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.allow, "GET");
            assert.equal(reply.headers["access-control-allow-origin"], undefined);
        }
    });
});

describe("POST /api/approvals/answer", () => {
    test("with a yes and a passkey assertion is 202, and writes the answer for the gateway", async () => {
        const { port, token, stateDir, question } = await benchWithQuestion();
        const sent = goAhead(question.id);
        const reply = await answer(port, token, sent);
        assert.equal(reply.status, 202, reply.body);
        assert.deepEqual(reply.json(), { ok: true });
        const file = path.join(stateDir, "approvals", "answers", `${question.id}.json`);
        const written = JSON.parse(readFileSync(file, "utf8"));
        assert.equal(written.choice, "allow");
        assert.deepEqual(written.assertion, sent.assertion);
        assert.equal(statSync(file).mode & 0o777, 0o600);
    });

    test("with a no needs no assertion", async () => {
        const { port, token, stateDir, question } = await benchWithQuestion();
        assert.equal((await answer(port, token, { id: question.id, choice: "decline" })).status, 202);
        const written = JSON.parse(
            readFileSync(path.join(stateDir, "approvals", "answers", `${question.id}.json`), "utf8"),
        );
        assert.deepEqual([written.choice, written.assertion], ["decline", undefined]);
    });

    test("is refused with no session (401) and from any other origin (403), and nothing is written", async () => {
        const { port, token, stateDir, question } = await benchWithQuestion();
        const sent = goAhead(question.id);
        const json = { "content-type": "application/json" };
        assert.equal((await answer(port, undefined, sent)).status, 401);
        assert.equal((await answer(port, "A".repeat(43), sent)).status, 401);
        for (const origin of [
            `http://127.0.0.1:${port}`,
            "http://localhost:1",
            "http://evil.example",
            "null",
            `https://localhost:${port}`,
        ]) {
            assert.equal((await answer(port, token, sent, { ...json, origin })).status, 403, origin);
        }
        assert.equal((await answer(port, token, sent, json)).status, 403, "no Origin at all");
        assert.equal(
            (await answer(port, token, sent, { ...json, origin: `http://localhost:${port}`, host: "evil.example" }))
                .status,
            403,
        );
        assert.deepEqual(readdirSync(path.join(stateDir, "approvals", "answers")), []);
    });

    test("needs content-type application/json", async () => {
        const { port, token, question } = await benchWithQuestion();
        const origin = `http://localhost:${port}`;
        for (const type of [
            "text/plain",
            "application/x-www-form-urlencoded",
            "application/jsonx",
            "multipart/form-data",
        ]) {
            assert.equal(
                (await answer(port, token, goAhead(question.id), { origin, "content-type": type })).status,
                415,
                type,
            );
        }
        assert.equal((await answer(port, token, goAhead(question.id), { origin })).status, 415, "no type");
        assert.equal(
            (
                await answer(
                    port,
                    token,
                    { id: question.id, choice: "decline" },
                    { origin, "content-type": "application/json; charset=utf-8" },
                )
            ).status,
            202,
        );
    });

    test("takes at most 64 KiB (413) and only JSON (400)", async () => {
        const { port, token, question } = await benchWithQuestion();
        const big = JSON.stringify({ id: question.id, choice: "decline", pad: "x".repeat(64 * 1024) });
        assert.ok(big.length > 64 * 1024);
        assert.equal((await answer(port, token, big)).status, 413);
        const near = JSON.stringify({ id: question.id, choice: "decline", pad: "x".repeat(60 * 1024) });
        assert.equal((await answer(port, token, near)).status, 400, "under the cap, but an unknown key");
        assert.equal((await answer(port, token, "{not json")).status, 400);
        assert.equal((await answer(port, token, "")).status, 400);
    });

    test("is 400 for a bad id, a bad choice, a yes with no assertion, a no with one and any unknown key", async () => {
        const { port, token, question } = await benchWithQuestion();
        const cases: [string, unknown][] = [
            ["no id", { choice: "decline" }],
            ["an id that is not a UUID", { id: "nope", choice: "decline" }],
            ["an id that climbs", { id: `../${question.id}`, choice: "decline" }],
            ["a choice it does not know", { id: question.id, choice: "always" }],
            ["no choice", { id: question.id }],
            ["a yes with no assertion", { id: question.id, choice: "allow" }],
            ["a session yes with no assertion", { id: question.id, choice: "allow-session" }],
            ["a no with an assertion", { id: question.id, choice: "decline", assertion: assertionOf() }],
            ["an unknown key", { ...goAhead(question.id), extra: true }],
            [
                "an unknown key of the assertion",
                { id: question.id, choice: "allow", assertion: { ...assertionOf(), extra: "x" } },
            ],
            [
                "a field of the assertion that is not base64url",
                { id: question.id, choice: "allow", assertion: assertionOf({ signature: "not base64url!" }) },
            ],
            ["a body that is a list", [question.id]],
            ["a body that is null", null],
        ];
        for (const [what, body] of cases) {
            const reply = await answer(port, token, body);
            assert.equal(reply.status, 400, what);
            assert.equal(typeof reply.json().error, "string", what);
            assert.ok(reply.json().error.length < 120, `${what}: a short message`);
        }
    });

    test("is 404 for a question that is unknown, expired, stale or for another origin", async () => {
        const { port, token, stateDir } = await benchWithQuestion();
        assert.equal((await answer(port, token, goAhead(randomUUID()))).status, 404, "unknown");
        const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
        const [expired, stale, other] = [
            questionFor(`http://localhost:${port}`, { expiresAt: new Date(Date.now() - 1000).toISOString() }),
            questionFor(`http://localhost:${port}`, { gatewayPid: dead }),
            questionFor(`http://localhost:${port + 1}`),
        ];
        for (const question of [expired, stale, other]) putQuestion(stateDir, question);
        for (const [what, question] of [
            ["expired", expired],
            ["stale", stale],
            ["other origin", other],
        ] as const) {
            assert.equal((await answer(port, token, goAhead(question.id))).status, 404, what);
        }
        assert.deepEqual(readdirSync(path.join(stateDir, "approvals", "answers")), []);
    });

    test("is 400 for a choice the question does not offer", async () => {
        const stateDir = stateFolder();
        const bench = await startedWith({ stateDir });
        const asked = questionFor(bench.origin, { choices: ["allow", "decline"] });
        delete (asked.passkey.challenges as Record<string, unknown>)["allow-session"];
        putQuestion(stateDir, asked);
        const reply = await answer(bench.port, bench.token, {
            id: asked.id,
            choice: "allow-session",
            assertion: assertionOf(),
        });
        assert.equal(reply.status, 400);
        assert.match(reply.json().error, /does not offer/);
    });

    test("is 409 the second time, and keeps the first answer", async () => {
        const { port, token, stateDir, question } = await benchWithQuestion();
        assert.equal((await answer(port, token, { id: question.id, choice: "decline" })).status, 202);
        const file = path.join(stateDir, "approvals", "answers", `${question.id}.json`);
        const first = readFileSync(file, "utf8");
        const again = await answer(port, token, goAhead(question.id));
        assert.equal(again.status, 409);
        assert.match(again.json().error, /already has an answer/);
        assert.equal(readFileSync(file, "utf8"), first);
    });

    test("has no other method: 405 with Allow: POST, before any check", async () => {
        const { port, token } = await startedWith({ stateDir: stateFolder() });
        for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
            for (const headers of [{}, { ...bearer(token), origin: `http://localhost:${port}` }]) {
                const reply = await ask(port, { method, path: ANSWER, headers });
                assert.equal(reply.status, 405, method);
                assert.equal(reply.headers.allow, "POST");
                assert.equal(reply.headers["access-control-allow-origin"], undefined);
            }
        }
    });
});

describe("a workbench with no approvals", () => {
    test("answers 404 on both routes, after the same checks", async () => {
        const { port, token } = await startedWith();
        assert.equal((await ask(port, { path: "/api/approvals" })).status, 401);
        assert.equal((await ask(port, { path: "/api/approvals", headers: bearer(token) })).status, 404);
        assert.equal((await answer(port, token, goAhead(randomUUID()))).status, 404);
        assert.equal((await answer(port, undefined, goAhead(randomUUID()))).status, 401);
        assert.equal(
            (await answer(port, token, goAhead(randomUUID()), { "content-type": "application/json" })).status,
            403,
        );
    });
});

describe("the workbench's note that it is open", () => {
    test("is written once the server listens, and taken away when it closes", async () => {
        const stateDir = stateFolder();
        const server = await startUi({ source: idleSource, approvals: { stateDir } });
        const file = path.join(stateDir, "approvals", "workbench.json");
        const presence = JSON.parse(readFileSync(file, "utf8"));
        assert.deepEqual(presence, {
            version: 1,
            pid: process.pid,
            origin: server.origin,
            startedAt: presence.startedAt,
        });
        assert.equal(statSync(file).mode & 0o777, 0o600);
        assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
        await server.close();
        assert.deepEqual(readdirSync(path.dirname(file)).sort(), ["answers", "questions"]);
    });

    test("is left alone on close when it names another workbench", async () => {
        const stateDir = stateFolder();
        const server = await startUi({ source: idleSource, approvals: { stateDir } });
        const file = path.join(stateDir, "approvals", "workbench.json");
        const other = {
            version: 1,
            pid: process.pid + 1,
            origin: "http://localhost:9",
            startedAt: "2026-03-04T05:06:07.000Z",
        };
        writeFileSync(file, JSON.stringify(other), { mode: 0o600 });
        await server.close();
        assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), other);
    });

    test("is neither written nor taken away when the port asked for is taken, by this process's workbench or another's", async () => {
        const stateDir = stateFolder();
        const first = await startUi({ source: idleSource, approvals: { stateDir } });
        const file = path.join(stateDir, "approvals", "workbench.json");
        try {
            const before = readFileSync(file, "utf8");
            await assert.rejects(startUi({ source: idleSource, approvals: { stateDir }, port: first.port }), {
                code: "EADDRINUSE",
            });
            assert.equal(readFileSync(file, "utf8"), before, "the running workbench's note is as it was");
            assert.equal(JSON.parse(before).origin, first.origin);

            // A note of another process's workbench, on a port this one asks for and cannot have.
            const other = {
                version: 1,
                pid: process.pid + 1,
                origin: first.origin,
                startedAt: "2026-03-04T05:06:07.000Z",
            };
            writeFileSync(file, JSON.stringify(other), { mode: 0o600 });
            await assert.rejects(startUi({ source: idleSource, approvals: { stateDir }, port: first.port }), {
                code: "EADDRINUSE",
            });
            assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), other);
        } finally {
            await first.close();
        }
    });

    test("is not written when there are no approvals", async () => {
        const stateDir = stateFolder();
        const server = await startUi({ source: idleSource });
        await server.close();
        assert.deepEqual(readdirSync(stateDir), []);
    });

    test("makes the server refuse to start when it cannot be written", async () => {
        const stateDir = stateFolder();
        const elsewhere = stateFolder();
        symlinkSync(elsewhere, path.join(stateDir, "approvals"));
        await assert.rejects(startUi({ source: idleSource, approvals: { stateDir } }), /not a plain folder/);
        assert.deepEqual(readdirSync(elsewhere), []);
    });
});

describe("the live stream", () => {
    test("names the approvals section when a question comes, changes or goes, and when the registry does", async () => {
        const stateDir = stateFolder();
        const { port, token, origin } = await startedWith({ stateDir });
        const page = stream(port, token);
        await until(() => page.text().includes("event: connected"), "connected");
        const count = () => page.text().split('data: {"sections":["approvals"]}').length - 1;
        assert.equal(count(), 0, "nothing yet");

        const question = questionFor(origin);
        const file = putQuestion(stateDir, question);
        await until(() => count() === 1, "the question");
        writeFileSync(file, JSON.stringify({ ...question, problem: "The passkey could not be verified." }), {
            mode: 0o600,
        });
        await until(() => count() === 2, "the problem");
        putPasskeys(stateDir, [{ confirmedAt: "2026-03-04T05:06:07.000Z" }]);
        await until(() => count() === 3, "the registry");
        mkdirSync(path.join(stateDir, "elsewhere"));
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.equal(count(), 3, "nothing else moves it");
        page.stop();
    });

    test("never names it when there are no approvals", async () => {
        const { port, token } = await startedWith();
        const page = stream(port, token);
        await until(() => page.text().includes("event: connected"), "connected");
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.doesNotMatch(page.text(), /approvals/);
        page.stop();
    });
});

describe("the page may use a passkey", () => {
    test("no response carries a Permissions-Policy that withholds publickey-credentials-get", async () => {
        const { port, token, question } = await benchWithQuestion();
        const replies = [
            await ask(port, { path: "/" }),
            await ask(port, { path: "/api/approvals", headers: bearer(token) }),
            await answer(port, token, { id: question.id, choice: "decline" }),
            await ask(port, { path: "/", headers: { host: "evil.example" } }),
        ];
        for (const reply of replies) {
            const policy = reply.headers["permissions-policy"];
            if (policy === undefined) continue;
            assert.match(String(policy), /publickey-credentials-get=\((?:self|\*)\)/);
        }
        for (const reply of replies) assert.equal(reply.headers["feature-policy"], undefined);
    });
});
