// The workbench's side of the approval channel, as a hostile folder looks to it: questions that are not what a gateway
// writes, answers that are not what the page sends, and files that are links, loose or too big.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
    chmodSync,
    linkSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    symlinkSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { WORKBENCH_APPROVALS } from "@clawdbuilder/jig-protocol";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { Approvals, checkAnswer } from "../src/approvals.ts";
import { HttpError } from "../src/http.ts";
import { assertionOf, b64, putPasskeys, putQuestion, questionFor, stateFolder } from "./support.ts";

const ORIGIN = "http://localhost:4321";
const answersOf = (stateDir: string) => path.join(stateDir, "approvals", "answers");

function opened(options: { pid?: number; now?: () => number } = {}) {
    const stateDir = stateFolder();
    const approvals = new Approvals({ stateDir, ...options });
    approvals.claim(ORIGIN);
    return { stateDir, approvals };
}

const mode = (file: string): number => statSync(file).mode & 0o777;

function refused(run: () => unknown, status: number, message?: RegExp): void {
    assert.throws(run, (error: unknown) => {
        assert.ok(error instanceof HttpError, String(error));
        assert.equal(error.status, status, error.message);
        if (message !== undefined) assert.match(error.message, message);
        return true;
    });
}

/** The pid of a process that has ended. */
const deadPid = (): number => spawnSync(process.execPath, ["-e", "0"]).pid;

describe("claiming the workbench", () => {
    test("writes workbench.json with this pid, the origin and a start time, privately", () => {
        const { stateDir } = opened();
        const dir = path.join(stateDir, "approvals");
        const file = path.join(dir, WORKBENCH_APPROVALS.presenceFile);
        const presence = JSON.parse(readFileSync(file, "utf8"));
        assert.deepEqual(Object.keys(presence).sort(), ["origin", "pid", "startedAt", "version"]);
        assert.equal(presence.version, 1);
        assert.equal(presence.pid, process.pid);
        assert.equal(presence.origin, ORIGIN);
        assert.ok(Number.isFinite(Date.parse(presence.startedAt)));
        assert.equal(mode(file), 0o600);
        for (const folder of [dir, path.join(dir, "questions"), path.join(dir, "answers")]) {
            assert.equal(mode(folder), 0o700, folder);
        }
        assert.deepEqual(readdirSync(dir).sort(), ["answers", "questions", "workbench.json"]);
    });

    test("is refused for anything but a localhost origin", () => {
        const approvals = new Approvals({ stateDir: stateFolder() });
        for (const origin of [
            "https://localhost:1",
            "http://127.0.0.1:1",
            "http://localhost",
            "http://localhost:1/x",
        ]) {
            assert.throws(() => approvals.claim(origin), origin);
        }
    });

    test("tightens a folder that was left open, and refuses one that is a link", () => {
        const stateDir = stateFolder();
        const dir = path.join(stateDir, "approvals");
        mkdirSync(dir, { mode: 0o755 });
        chmodSync(dir, 0o755);
        new Approvals({ stateDir }).claim(ORIGIN);
        assert.equal(mode(dir), 0o700);

        const other = stateFolder();
        mkdirSync(path.join(other, "elsewhere"));
        symlinkSync(path.join(other, "elsewhere"), path.join(other, "approvals"));
        assert.throws(() => new Approvals({ stateDir: other }).claim(ORIGIN), /not a plain folder/);
        assert.deepEqual(readdirSync(path.join(other, "elsewhere")), [], "nothing was written through the link");
    });

    test("is replaced whole by a later claim", () => {
        const { stateDir, approvals } = opened();
        approvals.claim("http://localhost:5555");
        const file = path.join(stateDir, "approvals", "workbench.json");
        assert.equal(JSON.parse(readFileSync(file, "utf8")).origin, "http://localhost:5555");
        assert.deepEqual(readdirSync(path.join(stateDir, "approvals")).sort(), [
            "answers",
            "questions",
            "workbench.json",
        ]);
    });
});

describe("releasing the workbench", () => {
    test("removes workbench.json", () => {
        const { stateDir, approvals } = opened();
        approvals.release();
        assert.deepEqual(readdirSync(path.join(stateDir, "approvals")).sort(), ["answers", "questions"]);
        approvals.release();
    });

    test("leaves the file of another pid alone", () => {
        const stateDir = stateFolder();
        const first = new Approvals({ stateDir, pid: 101 });
        const second = new Approvals({ stateDir, pid: 202 });
        first.claim(ORIGIN);
        second.claim("http://localhost:5555");
        const file = path.join(stateDir, "approvals", "workbench.json");
        first.release();
        assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, 202, "the second workbench's note stays");
        second.release();
        assert.throws(() => statSync(file));
    });

    test("leaves a file that is not a plain private file of this user's alone", () => {
        const { stateDir, approvals } = opened();
        const file = path.join(stateDir, "approvals", "workbench.json");
        chmodSync(file, 0o666);
        approvals.release();
        assert.ok(statSync(file));
    });
});

describe("the questions listed", () => {
    test("are the valid ones that wait for this workbench, oldest first", () => {
        const { stateDir, approvals } = opened();
        const now = Date.now();
        const later = questionFor(ORIGIN, { askedAt: new Date(now - 1000).toISOString() });
        const earlier = questionFor(ORIGIN, {
            askedAt: new Date(now - 5000).toISOString(),
            choices: ["allow", "decline"],
        });
        delete (earlier.passkey.challenges as Record<string, unknown>)["allow-session"];
        putQuestion(stateDir, later);
        putQuestion(stateDir, earlier);
        const listed = approvals.list();
        assert.deepEqual(
            listed.questions.map((question) => question.id),
            [earlier.id, later.id],
        );
        assert.deepEqual(listed.questions[1], later);
        assert.equal(listed.passkeys, 0);
    });

    test("leave out a question that has expired, whose gateway is gone, or that is for another origin", () => {
        const { stateDir, approvals } = opened();
        const good = questionFor(ORIGIN);
        putQuestion(stateDir, good);
        putQuestion(stateDir, questionFor(ORIGIN, { expiresAt: new Date(Date.now() - 1000).toISOString() }));
        putQuestion(stateDir, questionFor(ORIGIN, { gatewayPid: deadPid() }));
        putQuestion(stateDir, questionFor("http://localhost:4322"));
        assert.deepEqual(
            approvals.list().questions.map((question) => question.id),
            [good.id],
        );
    });

    test("follow the clock the workbench is given", () => {
        let now = Date.now();
        const { stateDir, approvals } = opened({ now: () => now });
        const question = questionFor(ORIGIN, { expiresAt: new Date(now + 60_000).toISOString() });
        putQuestion(stateDir, question);
        assert.equal(approvals.list().questions.length, 1);
        now += 61_000;
        assert.equal(approvals.list().questions.length, 0);
    });

    test("are none before the workbench has claimed an origin", () => {
        const stateDir = stateFolder();
        const approvals = new Approvals({ stateDir });
        putQuestion(stateDir, questionFor(ORIGIN));
        assert.deepEqual(approvals.list().questions, []);
    });

    test("must be what a gateway writes: version 1, the file's name as id, the required strings, the right choices", () => {
        const { stateDir, approvals } = opened();
        const mutations: [string, (question: any) => void][] = [
            ["version 2", (q) => (q.version = 2)],
            ["another id", (q) => (q.id = randomUUID())],
            ["no header", (q) => delete q.header],
            ["an empty tool", (q) => (q.tool = "")],
            ["a summary that is not text", (q) => (q.summary = 4)],
            ["a pid that is not a whole number", (q) => (q.gatewayPid = 1.5)],
            ["a pid of 0", (q) => (q.gatewayPid = 0)],
            ["an agent that is not text", (q) => (q.agent = ["x"])],
            ["a format it does not know", (q) => (q.format = "html")],
            ["a time that is not one", (q) => (q.expiresAt = "soon")],
            ["no decline", (q) => (q.choices = ["allow"])],
            ["no allow", (q) => (q.choices = ["decline"])],
            ["a choice it does not know", (q) => (q.choices = ["allow", "decline", "always"])],
            ["a choice twice", (q) => (q.choices = ["allow", "allow", "decline"])],
            ["allow-session offered with no challenge", (q) => delete q.passkey.challenges["allow-session"]],
            ["no challenge for allow", (q) => delete q.passkey.challenges.allow],
            ["a challenge of the wrong size", (q) => (q.passkey.challenges.allow = b64(16))],
            ["a challenge that is not base64url", (q) => (q.passkey.challenges.allow = "+".repeat(43))],
            ["another relying party", (q) => (q.passkey.rpId = "example.com")],
            ["an origin that is not localhost", (q) => (q.passkey.origin = "http://example.com:80")],
            ["no credential ids", (q) => (q.passkey.credentialIds = [])],
            ["a credential id that is not base64url", (q) => (q.passkey.credentialIds = ["a b"])],
            ["no passkey part", (q) => delete q.passkey],
        ];
        for (const [what, change] of mutations) {
            const question = questionFor(ORIGIN);
            const name = question.id;
            change(question);
            putQuestion(stateDir, question, name);
            assert.deepEqual(approvals.list().questions, [], `${what} is not shown`);
            unlinkSync(path.join(stateDir, "approvals", "questions", `${name}.json`));
        }
    });

    test("do not carry what the contract does not name, and keep a problem the gateway wrote", () => {
        const { stateDir, approvals } = opened();
        const question: any = questionFor(ORIGIN, { problem: "The passkey could not be verified." });
        question.preview = { html: "<b>x</b>" };
        question.extra = true;
        putQuestion(stateDir, question);
        const [listed] = approvals.list().questions as [WorkbenchQuestion];
        assert.equal(listed.problem, "The passkey could not be verified.");
        assert.equal("preview" in listed, false);
        assert.equal("extra" in listed, false);
    });

    test("are skipped when the file is not a plain private file of this user's", () => {
        const { stateDir, approvals } = opened();
        const dir = path.join(stateDir, "approvals", "questions");
        const good = questionFor(ORIGIN);
        putQuestion(stateDir, good);

        const loose = questionFor(ORIGIN);
        chmodSync(putQuestion(stateDir, loose), 0o666);

        const target = questionFor(ORIGIN);
        const elsewhere = path.join(stateFolder(), "target.json");
        writeFileSync(elsewhere, JSON.stringify(target), { mode: 0o600 });
        symlinkSync(elsewhere, path.join(dir, `${target.id}.json`));

        const twice = questionFor(ORIGIN);
        const original = putQuestion(stateDir, twice);
        linkSync(original, path.join(stateFolder(), "second-name.json"));

        const big = questionFor(ORIGIN, { body: "x".repeat(WORKBENCH_APPROVALS.questionMaxBytes) });
        putQuestion(stateDir, big);

        writeFileSync(path.join(dir, `${randomUUID()}.json`), "not json", { mode: 0o600 });
        writeFileSync(path.join(dir, "notes.json"), JSON.stringify(questionFor(ORIGIN)), { mode: 0o600 });
        writeFileSync(path.join(dir, `${randomUUID().toUpperCase()}.json`), "{}", { mode: 0o600 });
        mkdirSync(path.join(dir, `${randomUUID()}.json`));

        assert.deepEqual(
            approvals.list().questions.map((question) => question.id),
            [good.id],
        );
    });

    test("are none when the questions folder is a link, or open to others", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN);
        putQuestion(stateDir, question);
        const dir = path.join(stateDir, "approvals", "questions");
        chmodSync(dir, 0o777);
        assert.deepEqual(approvals.list().questions, []);
        chmodSync(dir, 0o700);
        assert.equal(approvals.list().questions.length, 1);

        // The same folder reached through a link is not read, though the questions in it are plain files.
        const real = path.join(stateDir, "approvals", "questions-real");
        renameSync(dir, real);
        symlinkSync(real, dir);
        assert.deepEqual(approvals.list().questions, []);
    });

    test("are none when the approvals folder is a link", () => {
        const { stateDir, approvals } = opened();
        putQuestion(stateDir, questionFor(ORIGIN));
        const dir = path.join(stateDir, "approvals");
        const real = path.join(stateDir, "approvals-real");
        renameSync(dir, real);
        symlinkSync(real, dir);
        assert.deepEqual(approvals.list().questions, []);
    });
});

describe("the passkey count", () => {
    test("counts the registry's entries that say they were confirmed, and checks nothing else", () => {
        const { stateDir, approvals } = opened();
        assert.equal(approvals.list().passkeys, 0, "no registry");
        putPasskeys(stateDir, [
            { credentialId: "a", confirmedAt: "2026-03-04T05:06:07.000Z" },
            { credentialId: "b", confirmedAt: "2026-03-04T05:06:07.000Z" },
            { credentialId: "c" },
            { credentialId: "d", confirmedAt: "" },
            "nonsense",
        ]);
        assert.equal(approvals.list().passkeys, 2);
    });

    test("is 0 when the registry is not a plain private file of this user's, or is not one", () => {
        const { stateDir, approvals } = opened();
        const file = putPasskeys(stateDir, [{ confirmedAt: "2026-03-04T05:06:07.000Z" }]);
        assert.equal(approvals.list().passkeys, 1);
        chmodSync(file, 0o666);
        assert.equal(approvals.list().passkeys, 0, "others can write it");
        chmodSync(file, 0o600);
        assert.equal(approvals.list().passkeys, 1);
        writeFileSync(file, '{"version":2,"passkeys":[{"confirmedAt":"x"}]}');
        assert.equal(approvals.list().passkeys, 0, "another version");
        writeFileSync(file, "[");
        assert.equal(approvals.list().passkeys, 0, "not JSON");
        unlinkSync(file);
        symlinkSync(path.join(stateFolder(), "elsewhere.json"), file);
        assert.equal(approvals.list().passkeys, 0, "a link");
    });
});

describe("the revision", () => {
    test("changes when a question comes, changes or goes, and when the registry does, and not otherwise", () => {
        const { stateDir, approvals } = opened();
        const first = approvals.revision();
        assert.equal(approvals.revision(), first);

        const question = questionFor(ORIGIN);
        const file = putQuestion(stateDir, question);
        const withQuestion = approvals.revision();
        assert.notEqual(withQuestion, first);
        assert.equal(approvals.revision(), withQuestion);

        writeFileSync(file, JSON.stringify({ ...question, problem: "The passkey could not be verified." }), {
            mode: 0o600,
        });
        const withProblem = approvals.revision();
        assert.notEqual(withProblem, withQuestion);

        const registry = putPasskeys(stateDir, [{ confirmedAt: "2026-03-04T05:06:07.000Z" }]);
        const withRegistry = approvals.revision();
        assert.notEqual(withRegistry, withProblem);
        utimesSync(registry, new Date(), new Date(Date.now() + 5000));
        const touched = approvals.revision();
        assert.notEqual(touched, withRegistry, "the registry's time counts");

        unlinkSync(file);
        assert.notEqual(approvals.revision(), touched);
    });

    test("changes when a question expires, though no file did", () => {
        let now = Date.now();
        const { stateDir, approvals } = opened({ now: () => now });
        putQuestion(stateDir, questionFor(ORIGIN, { expiresAt: new Date(now + 60_000).toISOString() }));
        const before = approvals.revision();
        now += 61_000;
        assert.notEqual(approvals.revision(), before);
    });
});

describe("an answer", () => {
    const yes = (id: string, choice = "allow") => ({ id, choice, assertion: assertionOf() });

    test("is written for the gateway: version, id, choice, the assertion's five fields and a time; private, with no leftovers", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN);
        putQuestion(stateDir, question);
        const assertion = assertionOf({ userHandle: b64("user") });
        approvals.answer({ id: question.id, choice: "allow-session", assertion });
        const file = path.join(answersOf(stateDir), `${question.id}.json`);
        const written = JSON.parse(readFileSync(file, "utf8"));
        assert.deepEqual(Object.keys(written).sort(), ["answeredAt", "assertion", "choice", "id", "version"]);
        assert.equal(written.version, 1);
        assert.equal(written.id, question.id);
        assert.equal(written.choice, "allow-session");
        assert.deepEqual(written.assertion, assertion);
        assert.ok(Number.isFinite(Date.parse(written.answeredAt)));
        assert.equal(mode(file), 0o600);
        assert.equal(statSync(file).nlink, 1);
        assert.deepEqual(readdirSync(answersOf(stateDir)), [`${question.id}.json`]);
        assert.ok(statSync(file).size <= WORKBENCH_APPROVALS.answerMaxBytes);
    });

    test("to a no carries no assertion", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN);
        putQuestion(stateDir, question);
        approvals.answer({ id: question.id, choice: "decline" });
        const written = JSON.parse(readFileSync(path.join(answersOf(stateDir), `${question.id}.json`), "utf8"));
        assert.deepEqual(Object.keys(written).sort(), ["answeredAt", "choice", "id", "version"]);
        assert.equal(written.choice, "decline");
    });

    test("is written once: the second is 409 and changes nothing", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN);
        putQuestion(stateDir, question);
        approvals.answer(yes(question.id));
        const file = path.join(answersOf(stateDir), `${question.id}.json`);
        const before = readFileSync(file, "utf8");
        refused(() => approvals.answer({ id: question.id, choice: "decline" }), 409);
        refused(() => approvals.answer(yes(question.id)), 409);
        assert.equal(readFileSync(file, "utf8"), before);
        assert.deepEqual(readdirSync(answersOf(stateDir)), [`${question.id}.json`], "no temporary file is left");
    });

    test("is 409 when something is already at the answer's name, a link included", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN);
        putQuestion(stateDir, question);
        symlinkSync(path.join(stateFolder(), "nowhere.json"), path.join(answersOf(stateDir), `${question.id}.json`));
        refused(() => approvals.answer(yes(question.id)), 409);
    });

    test("is 404 for a question that is not there, has expired, has no gateway or is for another origin", () => {
        const { stateDir, approvals } = opened();
        refused(() => approvals.answer(yes(randomUUID())), 404);
        for (const patch of [
            { expiresAt: new Date(Date.now() - 1000).toISOString() },
            { gatewayPid: deadPid() },
            { passkey: { ...questionFor(ORIGIN).passkey, origin: "http://localhost:4322" } },
        ]) {
            const question = questionFor(ORIGIN, patch);
            putQuestion(stateDir, question);
            refused(() => approvals.answer(yes(question.id)), 404);
        }
        assert.deepEqual(readdirSync(answersOf(stateDir)), []);
    });

    test("is 400 for a choice the question does not offer", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN, { choices: ["allow", "decline"] });
        delete (question.passkey.challenges as Record<string, unknown>)["allow-session"];
        putQuestion(stateDir, question);
        refused(() => approvals.answer(yes(question.id, "allow-session")), 400, /does not offer/);
        assert.deepEqual(readdirSync(answersOf(stateDir)), []);
        approvals.answer(yes(question.id));
    });

    test("is 400 for a yes with no passkey, a no with one, a choice it does not know, and a bad id", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN);
        putQuestion(stateDir, question);
        refused(() => approvals.answer({ id: question.id, choice: "allow" }), 400, /needs a passkey/);
        refused(() => approvals.answer({ id: question.id, choice: "allow-session" }), 400, /needs a passkey/);
        refused(
            () => approvals.answer({ id: question.id, choice: "decline", assertion: assertionOf() }),
            400,
            /no passkey/,
        );
        refused(() => approvals.answer({ id: question.id, choice: "always", assertion: assertionOf() }), 400);
        refused(() => approvals.answer({ id: question.id, assertion: assertionOf() }), 400);
        for (const id of ["", "x", question.id.toUpperCase(), `${question.id}.json`, `../${question.id}`, 4, null]) {
            refused(() => approvals.answer({ id, choice: "decline" }), 400);
        }
        for (const body of [null, [], "x", 4, true]) refused(() => approvals.answer(body), 400);
        assert.deepEqual(readdirSync(answersOf(stateDir)), []);
    });

    test("is 400 for a key the workbench does not know, in the answer or in the assertion", () => {
        const { stateDir, approvals } = opened();
        const question = questionFor(ORIGIN);
        putQuestion(stateDir, question);
        refused(() => approvals.answer({ ...yes(question.id), extra: 1 }), 400, /does not know/);
        refused(() => approvals.answer({ id: question.id, choice: "decline", answeredAt: "x" }), 400, /does not know/);
        refused(
            () => approvals.answer({ id: question.id, choice: "allow", assertion: { ...assertionOf(), extra: "x" } }),
            400,
            /does not know/,
        );
        assert.deepEqual(readdirSync(answersOf(stateDir)), []);
    });

    test("is 400 unless each field of the assertion is base64url within its cap", () => {
        const fields = {
            credentialId: 2048,
            clientDataJSON: 8192,
            authenticatorData: 4096,
            signature: 2048,
            userHandle: 512,
        } as const;
        for (const [field, cap] of Object.entries(fields)) {
            const { stateDir, approvals } = opened();
            const question = questionFor(ORIGIN);
            putQuestion(stateDir, question);
            const send = (value: unknown) =>
                approvals.answer({ id: question.id, choice: "allow", assertion: { ...assertionOf(), [field]: value } });
            for (const bad of [Buffer.alloc(cap + 1, 1).toString("base64url"), "", "a=", "a b", "+/", 7, null, ["a"]]) {
                refused(() => send(bad), 400, new RegExp(field));
            }
            send(Buffer.alloc(cap, 1).toString("base64url"));
            assert.equal(readdirSync(answersOf(stateDir)).length, 1, field);
        }
        const { approvals } = opened();
        for (const field of ["credentialId", "clientDataJSON", "authenticatorData", "signature"] as const) {
            const assertion: Record<string, unknown> = { ...assertionOf() };
            delete assertion[field];
            refused(() => approvals.answer({ id: randomUUID(), choice: "allow", assertion }), 400, new RegExp(field));
        }
    });

    test("is checked for form before the question is looked for", () => {
        assert.deepEqual(checkAnswer({ id: randomUUID(), choice: "decline" }).choice, "decline");
        refused(() => checkAnswer({ id: randomUUID(), choice: "allow" }), 400);
    });
});
