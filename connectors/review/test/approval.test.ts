// The approval service with a stand-in review session: an approval is a verified passkey assertion over a challenge bound
// to the review and the diff the page showed, and nothing else approves. A passkey change waits for the person's yes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { PasskeyStore } from "@clawdbuilder/jig-runtime";
import { ApprovalError, ApprovalService } from "../src/approval.ts";
import type { PendingPasskey } from "../src/approval.ts";
import type { ReviewRecord } from "../src/types.ts";
import { FakeAuthenticator } from "../../../packages/runtime/test/authenticator.ts";

const ORIGIN = "http://localhost:4321";
const dirs: string[] = [];
after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function review(diffHash = "a".repeat(64)): ReviewRecord {
    return {
        id: "2026-12-01T10-00-00-000Z-abc123",
        headSha: "0".repeat(40),
        fileScope: "branch",
        repos: [],
        status: "awaiting-review",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
        comments: [],
        resolutions: [],
        iterations: [{ id: 1, createdAt: "", diff: "", diffHash, submittedCommentIds: [], resolutionIds: [] }],
    };
}

function setup() {
    const dir = mkdtempSync(path.join(tmpdir(), "jig-review-approval-"));
    dirs.push(dir);
    const state = {
        current: review() as ReviewRecord | undefined,
        approved: [] as string[],
        pageApproved: 0,
        pending: [] as PendingPasskey[],
    };
    const service = new ApprovalService(
        {
            current: () => state.current,
            approved: async (_review, fingerprint) => {
                state.approved.push(fingerprint);
            },
            pageApproved: () => {
                state.pageApproved++;
            },
            passkeyPending: (change) => state.pending.push(change),
            changed: () => undefined,
        },
        new PasskeyStore(path.join(dir, "review", "passkeys.json")),
        () => [ORIGIN, "http://127.0.0.1:4321"],
    );
    return { service, state };
}

/** Registers a passkey and confirms it, as the person would through Jig's question. */
async function registered(service: ApprovalService, auth = new FakeAuthenticator()) {
    const challenge = service.registrationOptions().publicKey.challenge as string;
    const registering = service.register(auth.create({ challenge, origin: ORIGIN }));
    const pending = service.pending();
    assert.ok(pending);
    service.confirm(pending.fingerprint);
    return { auth, summary: await registering };
}

async function refused(run: () => Promise<unknown> | unknown, status: number, message: RegExp): Promise<void> {
    await assert.rejects(
        async () => run(),
        (error) => error instanceof ApprovalError && error.status === status && message.test(error.message),
    );
}

describe("passkey changes", () => {
    test("a new passkey is stored only after the person's yes, and approves nothing by itself", async () => {
        const { service, state } = setup();
        const auth = new FakeAuthenticator();
        const challenge = service.registrationOptions().publicKey.challenge as string;
        let settled = false;
        const registering = service.register(auth.create({ challenge, origin: ORIGIN })).finally(() => {
            settled = true;
        });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(settled, false, "the page waits for the person");
        assert.equal(service.passkeys().passkeys.length, 0, "nothing is stored before the yes");
        assert.match(service.passkeys().problems[0] ?? "", /Waiting for your answer in your agent session: register/);
        assert.equal(state.pending.length, 1);
        await refused(() => service.register(auth.create({ challenge, origin: ORIGIN })), 403, /not current/);
        assert.throws(() => service.confirm("f".repeat(64)), ApprovalError, "only the change that waits");
        service.confirm(state.pending[0]!.fingerprint);
        assert.equal((await registering).fingerprint, state.pending[0]!.fingerprint);
        assert.equal(service.passkeys().passkeys.length, 1);
        assert.deepEqual(state.approved, []);
    });

    test("a change nobody confirms is turned down when the review stops, and removing one waits too", async () => {
        const { service } = setup();
        const auth = new FakeAuthenticator();
        const challenge = service.registrationOptions().publicKey.challenge as string;
        const registering = service.register(auth.create({ challenge, origin: ORIGIN }));
        service.stop();
        await refused(() => registering, 409, /Not registered: The review ended/);
        assert.equal(service.pending(), undefined);
        const { summary } = await registered(service);
        const removing = service.removePasskey(summary.fingerprint);
        assert.equal(service.pending()?.kind, "remove");
        assert.equal(service.passkeys().passkeys.length, 1, "still there until the yes");
        service.confirm(summary.fingerprint);
        assert.deepEqual(await removing, { ok: true, method: "passkey" });
        assert.equal(service.passkeys().passkeys.length, 0);
    });
});

describe("approval", () => {
    test("a passkey assertion over the challenge for this review and diff approves it", async () => {
        const { service, state } = setup();
        const { auth, summary } = await registered(service);
        const options = service.approvalOptions("a".repeat(64));
        assert.equal(options.method, "passkey");
        assert.equal(options.method, "passkey");
        const challenge = options.method === "passkey" ? options.publicKey.challenge : "";
        assert.deepEqual(await service.approveWithPasskey(auth.get({ challenge, origin: ORIGIN })), {
            ok: true,
            method: "passkey",
        });
        assert.deepEqual(state.approved, [summary.fingerprint]);
        // The challenge is used up.
        await refused(() => service.approveWithPasskey(auth.get({ challenge, origin: ORIGIN })), 403, /not current/);
    });

    test("a diff hash the review does not hold, or a review that moved on after the challenge, is refused", async () => {
        const { service, state } = setup();
        const { auth } = await registered(service);
        assert.throws(() => service.approvalOptions("b".repeat(64)), /moved on since you loaded this page/);
        const options = service.approvalOptions("a".repeat(64));
        assert.ok(options.method === "passkey");
        state.current = review("c".repeat(64));
        await refused(
            () => service.approveWithPasskey(auth.get({ challenge: options.publicKey.challenge, origin: ORIGIN })),
            409,
            /changed while you were approving/,
        );
        assert.deepEqual(state.approved, []);
    });

    test("a wrong origin, a bad signature, an unregistered key and a review not waiting for the person are refused", async () => {
        const { service, state } = setup();
        const { auth } = await registered(service);
        const challenge = () => {
            const options = service.approvalOptions("a".repeat(64));
            assert.ok(options.method === "passkey");
            return options.publicKey.challenge;
        };
        await refused(
            () => service.approveWithPasskey(auth.get({ challenge: challenge(), origin: "https://evil.example" })),
            403,
            /origin/,
        );
        await refused(
            () =>
                service.approveWithPasskey(
                    auth.get({ challenge: challenge(), origin: ORIGIN }, { badSignature: true }),
                ),
            403,
            /signature/,
        );
        const stranger = new FakeAuthenticator();
        await refused(
            () => service.approveWithPasskey(stranger.get({ challenge: challenge(), origin: ORIGIN })),
            403,
            /not registered/,
        );
        await refused(() => service.approveWithPasskey({ id: "x", response: {} }), 400, /malformed/);
        state.current = { ...review(), status: "awaiting-agent" };
        assert.throws(() => service.approvalOptions("a".repeat(64)), /not waiting for you/);
        state.current = undefined;
        assert.throws(() => service.approvalOptions("a".repeat(64)), /No review is open/);
        assert.deepEqual(state.approved, []);
    });

    test("approving without a passkey is only noted, for the diff shown", async () => {
        const { service, state } = setup();
        assert.deepEqual(service.approvalOptions("a".repeat(64)), { method: "none", canRegister: true });
        const outcome = await service.approveWithoutPasskey("a".repeat(64));
        assert.equal(outcome.ok, false);
        assert.equal(state.pageApproved, 1);
        assert.deepEqual(state.approved, []);
        await refused(() => service.approveWithoutPasskey("b".repeat(64)), 409, /moved on/);
    });
});
