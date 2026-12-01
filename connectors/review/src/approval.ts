// How a review gets approved in its page, and how passkeys are added and removed. Only one thing approves: a passkey
// (WebAuthn) assertion. The page asks the device to sign a fresh challenge bound to the review and the diff it shows; the
// device checks the person (Windows Hello, Touch ID, a PIN) and signs; this module verifies the signature against a key
// the person registered. The agent cannot make that signature, so nothing it sends approves.
//
// "Approve without a passkey" only notes that the person pressed it: the agent is told, and the approval is finished in the
// agent session, where Jig asks the person (`workflow review`). A new or removed passkey waits for the person's yes there
// too: the `passkey` action always asks, and shows the fingerprint. Nothing here reads a secret: the store holds public keys.
import { randomBytes } from "node:crypto";
import { CHALLENGE_TTL_MS, ChallengeBook } from "./passkey/challenges.ts";
import { type PasskeyStore, PasskeyStoreError } from "./passkey/store.ts";
import type { StoredPasskey } from "./passkey/store.ts";
import {
    challengeOf,
    fingerprintOf,
    fromBase64Url,
    publicKeyFromSpki,
    RP_ID,
    toBase64Url,
    verifyAssertion,
    verifyRegistration,
    WebAuthnError,
} from "./passkey/webauthn.ts";
import type { PasskeySummary, ReviewRecord } from "./types.ts";

/** What went wrong, with the HTTP status the server answers. The message is for the person at the page. */
export class ApprovalError extends Error {
    public readonly status: number;
    public constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/** What approval needs from the review session. */
export interface ApprovalHost {
    /** The review the page is showing as the one to approve; undefined when none is open. */
    current(): ReviewRecord | undefined;
    /** Records the approval and announces it. Called only after a passkey assertion was verified for this diff. */
    approved(review: ReviewRecord, fingerprint: string): Promise<void>;
    /** The page's Approve was pressed without a passkey: noted on the record and told to the agent. Not an approval. */
    pageApproved(review: ReviewRecord): void;
    /** A passkey change waits for the person's yes in the agent session. */
    passkeyPending(change: PendingPasskey): void;
    /** Tells the open pages that something changed. */
    changed(): void;
}

/** A passkey change the person started in the page, waiting for their yes in the agent session. */
export interface PendingPasskey {
    kind: "register" | "remove";
    fingerprint: string;
    at: string;
}

interface Waiting extends PendingPasskey {
    stored?: StoredPasskey;
    settle(outcome: { ok: true } | { ok: false; message: string }): void;
    timer: ReturnType<typeof setTimeout>;
}

/** The options for `navigator.credentials.get`, with binary fields as base64url text. */
export type PublicKeyRequest = {
    challenge: string;
    rpId: string;
    timeout: number;
    userVerification: "required";
    allowCredentials: Array<{ type: "public-key"; id: string }>;
};

export type ApprovalOptions =
    | { method: "passkey"; publicKey: PublicKeyRequest }
    | { method: "none"; canRegister: boolean; problem?: string };

export type ApprovalResult = { ok: true; method: "passkey" } | { ok: false; message: string };

/** What a challenge was issued for. An approval is bound to the review and the diff the person was looking at. */
type Binding = { reviewId: string; diffHash: string } | undefined;

const MAX_CLIENT_DATA = 4096;
const MAX_AUTHENTICATOR_DATA = 2048;
const MAX_ATTESTATION = 16 * 1024;
const MAX_SIGNATURE = 1024;
/** How long a passkey change waits for the person's yes in the agent session. */
export const PENDING_TTL_MS = 5 * 60 * 1000;

export const WITHOUT_PASSKEY_MESSAGE =
    "Not approved yet. Without a passkey, the approval is finished in your agent session: the agent was told, and Jig " +
    "asks you there. Or register a passkey and approve with it.";

export class ApprovalService {
    private readonly host: ApprovalHost;
    private readonly store: PasskeyStore;
    private readonly origins: () => readonly string[];
    private readonly now: () => number;
    private readonly challenges: ChallengeBook<Binding>;
    private waiting: Waiting | undefined;
    /** One assertion is checked at a time, so a counter is never read and written by two at once. */
    private busy = false;

    public constructor(host: ApprovalHost, store: PasskeyStore, origins: () => readonly string[], now = Date.now) {
        this.host = host;
        this.store = store;
        this.origins = origins;
        this.now = now;
        this.challenges = new ChallengeBook<Binding>(now);
    }

    /** Forgets every challenge and turns down a waiting passkey change: the server stopped. */
    public stop(): void {
        this.challenges.clear();
        this.endWaiting({ ok: false, message: "The review ended before the passkey change was confirmed." });
    }

    // ---- passkey changes, confirmed in the agent session -----------------------------------------------------------

    /** The passkey change that waits for the person's yes, if any. */
    public pending(): PendingPasskey | undefined {
        const w = this.waiting;
        return w === undefined ? undefined : { kind: w.kind, fingerprint: w.fingerprint, at: w.at };
    }

    /** Carries out the waiting change after the person said yes in the agent session. The fingerprint is the one they saw. */
    public confirm(fingerprint: string): PendingPasskey {
        const w = this.waiting;
        if (w === undefined || w.fingerprint !== fingerprint) {
            throw new ApprovalError(409, "That passkey change is no longer waiting.");
        }
        if (w.kind === "register" && w.stored !== undefined) {
            const stored = { ...w.stored, confirmedAt: new Date(this.now()).toISOString() };
            this.mutate(() => this.store.add(stored));
        } else this.mutate(() => this.store.remove(w.fingerprint));
        const done = { kind: w.kind, fingerprint: w.fingerprint, at: w.at };
        this.endWaiting({ ok: true });
        this.host.changed();
        return done;
    }

    private startWaiting(
        change: Omit<Waiting, "settle" | "timer" | "at">,
    ): Promise<{ ok: true } | { ok: false; message: string }> {
        if (this.waiting !== undefined) {
            throw new ApprovalError(409, "Another passkey change waits for your answer in your agent session.");
        }
        return new Promise((resolve) => {
            const timer = setTimeout(
                () => this.endWaiting({ ok: false, message: "Not confirmed in your agent session in time." }),
                PENDING_TTL_MS,
            );
            timer.unref();
            this.waiting = { ...change, at: new Date(this.now()).toISOString(), settle: resolve, timer };
            this.host.passkeyPending({ kind: change.kind, fingerprint: change.fingerprint, at: this.waiting.at });
        });
    }

    private endWaiting(outcome: { ok: true } | { ok: false; message: string }): void {
        const w = this.waiting;
        if (w === undefined) return;
        this.waiting = undefined;
        clearTimeout(w.timer);
        w.settle(outcome);
    }

    // ---- the passkeys ----------------------------------------------------------------------------------------------

    public passkeys(): { passkeys: PasskeySummary[]; problems: string[]; problem?: string } {
        const read = this.store.read();
        const w = this.waiting;
        const waitingLine =
            w === undefined
                ? []
                : [`Waiting for your answer in your agent session: ${w.kind} the passkey ${grouped(w.fingerprint)}.`];
        return {
            passkeys: read.passkeys.map(summary),
            problems: [...waitingLine, ...read.problems],
            ...(read.unusable === undefined ? {} : { problem: `passkeys.json ${read.unusable}` }),
        };
    }

    /** Asks to remove a passkey; it is removed once the person says yes in the agent session. */
    public async removePasskey(fingerprint: string): Promise<ApprovalResult> {
        if (!this.store.read().passkeys.some((key) => key.fingerprint === fingerprint)) {
            throw new ApprovalError(404, "No such passkey.");
        }
        const outcome = await this.startWaiting({ kind: "remove", fingerprint });
        return outcome.ok ? { ok: true, method: "passkey" } : outcome;
    }

    /** What the page passes to `navigator.credentials.create`. */
    public registrationOptions(): { publicKey: Record<string, unknown> } {
        const read = this.store.read();
        if (read.unusable !== undefined)
            throw new ApprovalError(409, `Cannot register: passkeys.json ${read.unusable}.`);
        const challenge = this.challenges.issue("register", undefined);
        return {
            publicKey: {
                rp: { id: RP_ID, name: "Jig code review" },
                // A new random user handle each time, so a second registration does not replace the first on the device.
                user: { id: toBase64Url(randomBytes(16)), name: "reviewer", displayName: "Jig code reviewer" },
                challenge: toBase64Url(challenge.value),
                pubKeyCredParams: [
                    { type: "public-key", alg: -7 },
                    { type: "public-key", alg: -257 },
                ],
                timeout: CHALLENGE_TTL_MS,
                attestation: "none",
                authenticatorSelection: { userVerification: "required", residentKey: "discouraged" },
                excludeCredentials: read.passkeys.map((key) => ({ type: "public-key", id: key.credentialId })),
            },
        };
    }

    /**
     * Checks a new credential, then waits until the person confirms its fingerprint in the agent session. Registering a
     * passkey approves nothing.
     */
    public async register(body: unknown): Promise<PasskeySummary> {
        const input = readBody(body, ["clientDataJSON", "attestationObject"], {
            clientDataJSON: MAX_CLIENT_DATA,
            attestationObject: MAX_ATTESTATION,
        });
        const challenge = this.challenges.take("register", challengeFrom(input.clientDataJSON));
        if (challenge === undefined) {
            throw new ApprovalError(
                403,
                "That registration is not current: the challenge was used, expired or never issued.",
            );
        }
        let registration: ReturnType<typeof verifyRegistration>;
        try {
            registration = verifyRegistration({
                clientDataJSON: input.clientDataJSON,
                attestationObject: input.attestationObject,
                expectedChallenge: challenge.value,
                allowedOrigins: this.origins(),
            });
        } catch (error) {
            throw asApprovalError(error);
        }
        if (!input.id.equals(registration.credentialId)) {
            throw new ApprovalError(403, "The credential id does not match the attestation.");
        }
        const at = new Date(this.now()).toISOString();
        const stored: StoredPasskey = {
            credentialId: toBase64Url(registration.credentialId),
            algorithm: registration.key.algorithm,
            publicKey: registration.key.spki.toString("base64"),
            fingerprint: fingerprintOf(registration.key.spki),
            signCount: registration.signCount,
            createdAt: at,
            confirmedAt: at,
        };
        const outcome = await this.startWaiting({ kind: "register", fingerprint: stored.fingerprint, stored });
        if (!outcome.ok) throw new ApprovalError(409, `Not registered: ${outcome.message}`);
        return summary(stored);
    }

    // ---- approval --------------------------------------------------------------------------------------------------

    /** How the page can approve now: with a registered passkey (and a challenge bound to the diff it shows), or not yet. */
    public approvalOptions(displayedHash: string): ApprovalOptions {
        const review = this.openReview();
        if (displayedHash !== diffHashOf(review)) throw stale();
        const read = this.store.read();
        if (read.passkeys.length === 0) {
            return {
                method: "none",
                canRegister: read.unusable === undefined,
                ...(read.unusable === undefined ? {} : { problem: `passkeys.json ${read.unusable}` }),
            };
        }
        const challenge = this.challenges.issue("approve", { reviewId: review.id, diffHash: displayedHash });
        return {
            method: "passkey",
            publicKey: {
                challenge: toBase64Url(challenge.value),
                rpId: RP_ID,
                timeout: CHALLENGE_TTL_MS,
                userVerification: "required",
                allowCredentials: read.passkeys.map((key) => ({ type: "public-key", id: key.credentialId })),
            },
        };
    }

    /** Approves the open review when the assertion proves a registered passkey signed this server's challenge, issued for
     *  this review and the diff it holds now. */
    public async approveWithPasskey(body: unknown): Promise<ApprovalResult> {
        if (this.busy) throw new ApprovalError(409, "Another approval is being checked. Try again.");
        this.busy = true;
        try {
            const input = readBody(body, ["clientDataJSON", "authenticatorData", "signature"], {
                clientDataJSON: MAX_CLIENT_DATA,
                authenticatorData: MAX_AUTHENTICATOR_DATA,
                signature: MAX_SIGNATURE,
            });
            const challenge = this.challenges.take("approve", challengeFrom(input.clientDataJSON));
            if (challenge === undefined) {
                throw new ApprovalError(
                    403,
                    "That approval is not current: the challenge was used, expired or never issued.",
                );
            }
            const credentialId = toBase64Url(input.id);
            const passkey = this.store.read().passkeys.find((key) => key.credentialId === credentialId);
            if (passkey === undefined) throw new ApprovalError(403, "That passkey is not registered here.");
            let signCount: number;
            try {
                ({ signCount } = verifyAssertion({
                    clientDataJSON: input.clientDataJSON,
                    authenticatorData: input.authenticatorData,
                    signature: input.signature,
                    expectedChallenge: challenge.value,
                    allowedOrigins: this.origins(),
                    key: publicKeyFromSpki(Buffer.from(passkey.publicKey, "base64")),
                    storedSignCount: passkey.signCount,
                }));
            } catch (error) {
                throw asApprovalError(error);
            }
            // The person approved what the page showed when the challenge was issued: if the review moved on, they did not.
            const review = this.openReview();
            const bound = challenge.context;
            if (bound === undefined || bound.reviewId !== review.id || bound.diffHash !== diffHashOf(review)) {
                throw new ApprovalError(
                    409,
                    "The review changed while you were approving it. Look at it again, then approve.",
                );
            }
            this.mutate(() => this.store.recordUse(passkey.fingerprint, signCount, new Date(this.now()).toISOString()));
            await this.host.approved(review, passkey.fingerprint);
            return { ok: true, method: "passkey" };
        } finally {
            this.busy = false;
        }
    }

    /** Notes that Approve was pressed without a passkey, for the diff the page shows. It never approves. */
    public async approveWithoutPasskey(displayedHash: string): Promise<ApprovalResult> {
        const review = this.openReview();
        if (displayedHash !== diffHashOf(review)) throw stale();
        this.host.pageApproved(review);
        this.host.changed();
        return { ok: false, message: WITHOUT_PASSKEY_MESSAGE };
    }

    // ---- helpers ---------------------------------------------------------------------------------------------------

    private openReview(): ReviewRecord {
        const review = this.host.current();
        if (review === undefined) throw new ApprovalError(409, "No review is open.");
        if (review.status !== "awaiting-review") {
            throw new ApprovalError(
                409,
                review.status === "approved"
                    ? "This review is already approved."
                    : "This review is not waiting for you: it is waiting for the agent, or it ended.",
            );
        }
        return review;
    }

    /** A change to the passkey store: its refusal ("already registered", "unusable") is the person's to read. */
    private mutate<T>(change: () => T): T {
        try {
            return change();
        } catch (error) {
            if (error instanceof PasskeyStoreError) throw new ApprovalError(409, error.message);
            throw error;
        }
    }
}

/** A fingerprint in groups of eight digits, for a person to compare. */
export function grouped(fingerprint: string): string {
    return (fingerprint.match(/.{1,8}/g) ?? []).join(" ");
}

function summary(key: StoredPasskey): PasskeySummary {
    return {
        fingerprint: key.fingerprint,
        algorithm: key.algorithm,
        createdAt: key.createdAt,
        ...(key.lastUsedAt === undefined ? {} : { lastUsedAt: key.lastUsedAt }),
    };
}

function stale(): ApprovalError {
    return new ApprovalError(409, "The changes moved on since you loaded this page; reload to see them.");
}

export function diffHashOf(review: ReviewRecord): string {
    return review.iterations.at(-1)?.diffHash ?? "";
}

/** A failed WebAuthn check as the error the page shows; anything else is a bug and is thrown on. */
function asApprovalError(error: unknown): ApprovalError {
    if (error instanceof WebAuthnError) return new ApprovalError(403, `Not accepted: ${error.message}.`);
    throw error;
}

function challengeFrom(clientDataJSON: Buffer): Buffer {
    try {
        return challengeOf(clientDataJSON);
    } catch (error) {
        throw asApprovalError(error);
    }
}

/** The browser's JSON: `{ id, response: { <fields> } }`, every value base64url and each field under its limit. */
function readBody<Field extends string>(
    body: unknown,
    fields: readonly Field[],
    limits: Record<Field, number>,
): { id: Buffer } & Record<Field, Buffer> {
    const record =
        typeof body === "object" && body !== null && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : undefined;
    const response = record?.response;
    if (record === undefined || typeof response !== "object" || response === null) {
        throw new ApprovalError(400, "The request is not a WebAuthn response.");
    }
    try {
        const out: Record<string, Buffer> = { id: fromBase64Url(record.id, "the credential id") };
        if (out.id!.length === 0 || out.id!.length > 1023) {
            throw new WebAuthnError("malformed", "the credential id has a bad length");
        }
        for (const field of fields) {
            const bytes = fromBase64Url((response as Record<string, unknown>)[field], field);
            if (bytes.length === 0 || bytes.length > limits[field])
                throw new WebAuthnError("malformed", `${field} has a bad length`);
            out[field] = bytes;
        }
        return out as { id: Buffer } & Record<Field, Buffer>;
    } catch (error) {
        if (error instanceof WebAuthnError) throw new ApprovalError(400, `The request is malformed: ${error.message}.`);
        throw error;
    }
}
