// The person's side of the workbench, for a test: a real P-256 key such as an authenticator holds, registered in the
// state folder the way the passkey store writes it, an open workbench (`workbench.json`), and what the page does with a
// question: writes an answer file, with a passkey assertion for a yes.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { chmodSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import type { WorkbenchAssertion, WorkbenchChoice, WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { fingerprintOf, PasskeyStore, passkeysFile, toBase64Url } from "@clawdbuilder/jig-runtime";
import type { StoredPasskey } from "@clawdbuilder/jig-runtime";
import type { World } from "./support.ts";

export const ORIGIN = "http://localhost:4321";
const sha256 = (data: Uint8Array): Buffer => createHash("sha256").update(data).digest();

/** What can be got wrong in an assertion. Everything unset is right. */
export interface Faults {
    origin?: string;
    /** The flags byte of authenticatorData: user present is 0x01 and user verified 0x04. Default both. */
    flags?: number;
    /** The signature counter to report. Default: one more than the last. */
    counter?: number;
    badSignature?: boolean;
    type?: string;
}

/** A key that signs as an authenticator does: authenticatorData and the hash of clientDataJSON, in a DER signature. */
export class Passkey {
    public readonly credentialId = toBase64Url(randomBytes(16));
    public counter = 0;
    private readonly pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

    public stored(): StoredPasskey {
        const spki = this.pair.publicKey.export({ type: "spki", format: "der" });
        return {
            credentialId: this.credentialId,
            algorithm: "ES256",
            publicKey: spki.toString("base64"),
            fingerprint: fingerprintOf(spki),
            signCount: 0,
            createdAt: "2026-12-01T10:00:00.000Z",
            confirmedAt: "2026-12-01T10:00:05.000Z",
        };
    }

    public assert(challenge: string, faults: Faults = {}): WorkbenchAssertion {
        const clientData = Buffer.from(
            JSON.stringify({
                type: faults.type ?? "webauthn.get",
                challenge,
                origin: faults.origin ?? ORIGIN,
            }),
        );
        const counter = Buffer.alloc(4);
        counter.writeUInt32BE(faults.counter ?? ++this.counter);
        const authenticatorData = Buffer.concat([
            sha256(Buffer.from("localhost")),
            Buffer.from([faults.flags ?? 0x05]),
            counter,
        ]);
        const signature = sign("sha256", Buffer.concat([authenticatorData, sha256(clientData)]), this.pair.privateKey);
        if (faults.badSignature === true) signature[signature.length - 1]! ^= 0x01;
        return {
            credentialId: this.credentialId,
            clientDataJSON: toBase64Url(clientData),
            authenticatorData: toBase64Url(authenticatorData),
            signature: toBase64Url(signature),
        };
    }
}

/** Waits until `read` gives a value. */
export async function until<T>(read: () => T | undefined, what: string, ms = 8000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

/** A promise that is watched, so a test can say it is still waiting. */
export function watched<T>(promise: Promise<T>): { promise: Promise<T>; settled: boolean } {
    const state = { promise, settled: false };
    promise.then(
        () => (state.settled = true),
        () => (state.settled = true),
    );
    return state;
}

export interface Page {
    key: Passkey;
    /** The folder of the questions, and the folder of the answers. */
    questionsDir: string;
    answersDir: string;
    presence: string;
    /** Writes workbench.json: an open workbench, with fields changed by `over`. */
    open(over?: Record<string, unknown>): void;
    close(): void;
    questions(): WorkbenchQuestion[];
    /** The one question the gateway holds, once it is there. */
    question(): Promise<WorkbenchQuestion>;
    /** An answer file, written whole as the workbench does. */
    answer(question: WorkbenchQuestion, body: unknown): void;
    answered(
        question: WorkbenchQuestion,
        choice: WorkbenchChoice,
        extra?: Record<string, unknown>,
    ): Record<string, unknown>;
    /** A yes with a passkey assertion over the challenge of `choice`. */
    yes(question: WorkbenchQuestion, choice?: "allow" | "allow-session", faults?: Faults): void;
    no(question: WorkbenchQuestion): void;
    /** Waits until the gateway has taken and deleted the answer, and gives the problem it wrote, if any. */
    problem(question: WorkbenchQuestion): Promise<string | undefined>;
    /** Puts a file of the answer's name in place that is too big, that others can write, or that is a link. */
    plant(question: WorkbenchQuestion, kind: "big" | "loose" | "link"): void;
}

/** An open workbench for the state folder of `made`, with one key registered, or none. */
export function openWorkbench(made: World, options: { register?: boolean } = {}): Page {
    const key = new Passkey();
    if (options.register !== false) new PasskeyStore(passkeysFile(made.stateDir)).add(key.stored());
    const root = path.join(made.stateDir, "approvals");
    const questionsDir = path.join(root, "questions");
    const answersDir = path.join(root, "answers");
    const presence = path.join(root, "workbench.json");
    const page: Page = {
        key,
        questionsDir,
        answersDir,
        presence,
        open(over = {}) {
            privateDirIn(made.stateDir, "approvals");
            const body = {
                version: 1,
                pid: process.pid,
                origin: ORIGIN,
                startedAt: "2026-12-03T08:00:00.000Z",
                ...over,
            };
            replacePrivateFile(presence, JSON.stringify(body));
        },
        close() {
            rmSync(presence, { force: true });
        },
        questions() {
            try {
                return readdirSync(questionsDir)
                    .filter((name) => name.endsWith(".json"))
                    .map(
                        (name) => JSON.parse(readFileSync(path.join(questionsDir, name), "utf8")) as WorkbenchQuestion,
                    );
            } catch {
                return [];
            }
        },
        question: () => until(() => page.questions()[0], "the question file"),
        answer(question, body) {
            const text = typeof body === "string" ? body : JSON.stringify(body);
            replacePrivateFile(path.join(answersDir, `${question.id}.json`), text);
        },
        answered(question, choice, extra = {}) {
            return { version: 1, id: question.id, choice, answeredAt: new Date().toISOString(), ...extra };
        },
        yes(question, choice = "allow", faults = {}) {
            const challenge = question.passkey.challenges[choice] as string;
            page.answer(question, page.answered(question, choice, { assertion: key.assert(challenge, faults) }));
        },
        no(question) {
            page.answer(question, page.answered(question, "decline"));
        },
        async problem(question) {
            const file = path.join(answersDir, `${question.id}.json`);
            await until(() => {
                try {
                    readFileSync(file);
                    return undefined;
                } catch {
                    return true;
                }
            }, "the answer to be taken");
            const now = page.questions().find((asked) => asked.id === question.id);
            return now?.problem;
        },
        plant(question, kind) {
            const file = path.join(answersDir, `${question.id}.json`);
            if (kind === "big") {
                replacePrivateFile(
                    file,
                    JSON.stringify(page.answered(question, "decline", { padding: "x".repeat(70 * 1024) })),
                );
                return;
            }
            // Written under another name, then renamed into place, so the gateway never sees half a file.
            const other = path.join(root, `${question.id}.other`);
            writeFileSync(other, JSON.stringify(page.answered(question, "decline")), { mode: 0o600 });
            if (kind === "link") symlinkSync(other, file);
            else {
                chmodSync(other, 0o666);
                renameSync(other, file);
            }
        },
    };
    page.open();
    return page;
}
