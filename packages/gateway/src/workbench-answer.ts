// What the workbench sent back for one question. The file is parsed strictly, and a yes is accepted only when the passkey
// assertion in it checks out here: made over the challenge this gateway issued for that question and that choice, at the
// origin the question was published for, with relying party id `localhost`, user present and verified, by a key in the
// registry, and with a signature counter that went up. The workbench only carries the answer: nothing it writes, and no
// word in this file, approves by itself. A "Don't" needs no passkey, because it runs nothing.
//
// Every problem is a short fixed sentence for the person at the page. None repeats what the file said.
import type { WorkbenchAssertion, WorkbenchChoice, WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import {
    fromBase64Url,
    isObject,
    PasskeyStore,
    PasskeyStoreError,
    passkeysFile,
    publicKeyFromSpki,
    verifyAssertion,
    WebAuthnError,
} from "@clawdbuilder/jig-runtime";
import type { WebAuthnFailure } from "@clawdbuilder/jig-runtime";

export type Problem = { problem: string };

export interface ParsedAnswer {
    choice: WorkbenchChoice;
    /** For a yes, and only for a yes. */
    assertion?: WorkbenchAssertion;
}

const ANSWER_KEYS: ReadonlySet<string> = new Set(["version", "id", "choice", "assertion", "answeredAt"]);
/** Each field of an assertion and the most characters it may have. A real one is far smaller than any of these. */
const ASSERTION_CAPS = {
    credentialId: 2 * 1024,
    clientDataJSON: 8 * 1024,
    authenticatorData: 4 * 1024,
    signature: 2 * 1024,
    userHandle: 512,
} as const;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** A problem is one short sentence for the person at the page, and always says that nothing was approved. */
export const refusal = (sentence: string): string => `${sentence} Nothing was approved.`;
const bad = (sentence: string): Problem => ({ problem: refusal(sentence) });

/** What a failed passkey check means to the person. The reason is not repeated from what the file said. */
const WHY: Partial<Record<WebAuthnFailure, string>> = {
    signature: "The passkey signature could not be verified.",
    challenge: "The passkey answered a different question.",
    origin: "The passkey answer came from another page.",
    "user-present": "The passkey was not used by a person who was present.",
    "user-verified": "The passkey did not check who you are (PIN, fingerprint or face).",
    "sign-count": "The passkey's counter went backwards, so it may be a copy.",
};

function parseAssertion(value: unknown): WorkbenchAssertion | Problem {
    if (!isObject(value)) return bad("A yes came without a passkey answer.");
    if (Object.keys(value).some((key) => !Object.hasOwn(ASSERTION_CAPS, key))) {
        return bad("The passkey answer had a field it should not have.");
    }
    for (const [name, cap] of Object.entries(ASSERTION_CAPS)) {
        const field = value[name];
        if (field === undefined && name === "userHandle") continue;
        // A browser may hand back an empty user handle; the gateway reads none of it.
        const empty = name === "userHandle" && field === "";
        if (typeof field !== "string" || field.length > cap || !(empty || BASE64URL.test(field))) {
            return bad("The passkey answer was not in the form the gateway reads.");
        }
    }
    const { credentialId, clientDataJSON, authenticatorData, signature, userHandle } = value as Record<string, string>;
    return {
        credentialId: credentialId as string,
        clientDataJSON: clientDataJSON as string,
        authenticatorData: authenticatorData as string,
        signature: signature as string,
        ...(userHandle === undefined ? {} : { userHandle }),
    };
}

/** The answer in a file, or what is wrong with it. It does not check a passkey: `verifyYes` does. */
export function parseAnswer(text: string, question: Pick<WorkbenchQuestion, "id" | "choices">): ParsedAnswer | Problem {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return bad("The answer could not be read.");
    }
    if (!isObject(value)) return bad("The answer could not be read.");
    if (Object.keys(value).some((key) => !ANSWER_KEYS.has(key)))
        return bad("The answer had a field it should not have.");
    if (value.version !== 1) return bad("The answer was not in a version the gateway reads.");
    if (value.id !== question.id) return bad("The answer was for another question.");
    const choice = question.choices.find((offered) => offered === value.choice);
    if (choice === undefined) return bad("The answer chose something this question did not offer.");
    const at = value.answeredAt;
    if (typeof at !== "string" || at.length > 64 || Number.isNaN(Date.parse(at))) {
        return bad("The answer did not say when it was given.");
    }
    if (choice === "decline") {
        return Object.hasOwn(value, "assertion") ? bad("A decline came with a passkey answer.") : { choice };
    }
    const assertion = parseAssertion(value.assertion);
    return "problem" in assertion ? assertion : { choice, assertion };
}

export interface YesCheck {
    stateDir: string;
    /** What the gateway published, not what the file now says. */
    question: WorkbenchQuestion;
    choice: "allow" | "allow-session";
    assertion: WorkbenchAssertion;
    now: () => Date;
}

/** Checks the passkey behind a yes and records its use. Undefined when it holds, else what is wrong. Synchronous, so no
 *  two checks overlap and one counter is never read twice before it is written. */
export function verifyYes({ stateDir, question, choice, assertion, now }: YesCheck): undefined | Problem {
    const challenge = question.passkey.challenges[choice];
    if (challenge === undefined) return bad("That choice has no passkey challenge.");
    // Only the keys the question named, and of those only the ones still registered.
    if (!question.passkey.credentialIds.includes(assertion.credentialId)) {
        return bad("The passkey is not one this question was sent for.");
    }
    const store = new PasskeyStore(passkeysFile(stateDir));
    const registry = store.read();
    if (registry.unusable !== undefined)
        return bad("The registered passkeys cannot be read, so no passkey can be checked.");
    const stored = registry.passkeys.find((key) => key.credentialId === assertion.credentialId);
    if (stored === undefined) return bad("That passkey is not registered.");
    try {
        const { signCount } = verifyAssertion({
            clientDataJSON: fromBase64Url(assertion.clientDataJSON, "clientDataJSON"),
            authenticatorData: fromBase64Url(assertion.authenticatorData, "authenticatorData"),
            signature: fromBase64Url(assertion.signature, "the signature"),
            expectedChallenge: fromBase64Url(challenge, "the challenge"),
            allowedOrigins: [question.passkey.origin],
            key: publicKeyFromSpki(Buffer.from(stored.publicKey, "base64")),
            storedSignCount: stored.signCount,
        });
        store.recordUse(stored.fingerprint, signCount, now().toISOString());
    } catch (error) {
        if (error instanceof WebAuthnError) return bad(WHY[error.code] ?? "The passkey answer could not be verified.");
        if (error instanceof PasskeyStoreError)
            return bad("The passkey was checked, but its use could not be recorded.");
        return bad("The passkey could not be checked.");
    }
    return undefined;
}
