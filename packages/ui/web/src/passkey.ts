// The browser's side of a passkey answer. The question carries one challenge for each yes the gateway offered; this turns
// that into the browser's request, and the browser's answer into the fields the gateway checks. It holds no secret and
// decides nothing: the gateway verifies the signature, and refuses a yes that is not genuine. The same encoding as the
// review page's (connectors/review/web/src/passkeys.ts), written again here because a page does not import another's.
import type { WorkbenchAssertion, WorkbenchChoice, WorkbenchQuestion } from "@clawdbuilder/jig-protocol";

/** How long the browser waits for the person at the passkey prompt. */
export const PASSKEY_TIMEOUT_MS = 120_000;

/** Whether this browser can use a passkey at all. */
export function supportsPasskeys(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && typeof PublicKeyCredential !== "undefined" && navigator.credentials !== undefined;
}

export function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function bytesToBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** The challenge the gateway made for a choice, or undefined: a no has none, and neither has a yes it did not offer. */
export function challengeFor(question: WorkbenchQuestion, choice: WorkbenchChoice): string | undefined {
  if (choice === "decline" || !question.choices.includes(choice)) return undefined;
  return question.passkey.challenges[choice];
}

/** The request for `navigator.credentials.get`: the choice's challenge, the registered keys, and a person who must be verified. */
export function requestOptions(question: WorkbenchQuestion, choice: WorkbenchChoice): PublicKeyCredentialRequestOptions {
  const challenge = challengeFor(question, choice);
  if (challenge === undefined) throw new Error("This answer needs no passkey.");
  return {
    challenge: base64UrlToBytes(challenge),
    rpId: question.passkey.rpId,
    allowCredentials: question.passkey.credentialIds.map((id) => ({ type: "public-key", id: base64UrlToBytes(id) })),
    userVerification: "required",
    timeout: PASSKEY_TIMEOUT_MS,
  };
}

/** What the browser's answer holds, as far as this page reads it. */
export interface BrowserAssertion {
  rawId: ArrayBuffer;
  response: { clientDataJSON: ArrayBuffer; authenticatorData: ArrayBuffer; signature: ArrayBuffer; userHandle: ArrayBuffer | null };
}

/** The browser's answer as the fields the gateway checks, each binary value in base64url. */
export function assertionOf(credential: BrowserAssertion): WorkbenchAssertion {
  const { response } = credential;
  return {
    credentialId: bytesToBase64Url(credential.rawId),
    clientDataJSON: bytesToBase64Url(response.clientDataJSON),
    authenticatorData: bytesToBase64Url(response.authenticatorData),
    signature: bytesToBase64Url(response.signature),
    ...(response.userHandle === null || response.userHandle.byteLength === 0 ? {} : { userHandle: bytesToBase64Url(response.userHandle) }),
  };
}

/** Asks the person's authenticator to sign the challenge of one yes. Rejects when the person cancels or the browser refuses. */
export async function signWithPasskey(question: WorkbenchQuestion, choice: WorkbenchChoice, signal?: AbortSignal): Promise<WorkbenchAssertion> {
  const credential = await navigator.credentials.get({ publicKey: requestOptions(question, choice), ...(signal === undefined ? {} : { signal }) });
  const response = credential instanceof PublicKeyCredential ? credential.response : undefined;
  if (!(credential instanceof PublicKeyCredential) || !(response instanceof AuthenticatorAssertionResponse)) {
    throw new Error("The browser did not sign.");
  }
  return assertionOf({ rawId: credential.rawId, response });
}

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null ? ((error as { name?: unknown }).name as string | undefined) : undefined;

/** The person closed the passkey prompt, or it timed out: the browser calls both NotAllowedError, and nothing was signed. */
export function isCancelled(error: unknown): boolean {
  return errorName(error) === "NotAllowedError";
}

/** One line for a passkey prompt that failed for another reason. Nothing was sent. */
export function describePasskeyError(error: unknown): string {
  if (errorName(error) === "SecurityError") return "The browser would not use a passkey on this address. Nothing was sent.";
  if (errorName(error) === "AbortError") return "The passkey prompt was stopped. Nothing was sent.";
  const message = error instanceof Error && error.message !== "" ? error.message : "The passkey prompt failed.";
  return `${message.replace(/[.\s]+$/, "")}. Nothing was sent.`;
}
