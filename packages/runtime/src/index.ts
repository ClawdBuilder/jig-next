// @clawdbuilder/jig-runtime: the stateful part of Jig that knows no agent. Every public name is listed here; there is no
// `export *`, so adding to the surface is a line in this file.
export { CAP_CHARS, capResult, cleanupSpills, HEAD_CHARS, textOf } from "./cap.ts";
export type { Capped, CapOptions, ContentBlock } from "./cap.ts";
export { errorMessage, InputError, NotConfiguredError, RefusedError } from "./errors.ts";
export { execGit, execRun, TIMEOUT_CODE } from "./exec.ts";
export { ExecError, GIT_FIXED_FLAGS, resolveProgram, writableFolders } from "./exec-resolve.ts";
export type { ExecContext, ExecGuard } from "./exec-resolve.ts";
export { createHttp } from "./http.ts";
export type { HttpDeps } from "./http-auth.ts";
export { HttpError, isHttpError, isTransportRefusal, TransportRefusal } from "./http-error.ts";
export { DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS, MAX_MAX_BYTES, MAX_TIMEOUT_MS } from "./http-wire.ts";
export { createMasker, MaskError, readsAsJson } from "./mask/index.ts";
export type { Masker, MaskerOptions } from "./mask/index.ts";
export { createTokens } from "./oauth.ts";
export type { Login, Token, Tokens } from "./oauth.ts";
export { escapeHtml, renderPreviewPage, withoutActiveTags } from "./preview-html.ts";
export type { ApprovalForm, PreviewPage } from "./preview-html.ts";
export { createPreviewServer, DEFAULT_PREVIEW_TTL_MS } from "./preview-server.ts";
export type {
    ApprovalDecision,
    PreviewAnswer,
    PreviewRequest,
    PreviewServer,
    PreviewSession,
} from "./preview-server.ts";
export { CHALLENGE_TTL_MS, ChallengeBook } from "./passkey/challenges.ts";
export { passkeysFile, PasskeyStore, PasskeyStoreError } from "./passkey/store.ts";
export type { PasskeyRead, StoredPasskey } from "./passkey/store.ts";
export {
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
export type { WebAuthnFailure } from "./passkey/webauthn.ts";
export { createRelay, RELAY_PROTOCOL, RelayAnswerError, relayHealth, relayRequest } from "./relay.ts";
export type { RelayDeps, RelayHttp } from "./relay.ts";
export { PROBE_TIMEOUT_MS } from "./probe.ts";
export { isPolicyKey } from "./sections.ts";
export { CLOSE_GRACE_MS, createRuntime } from "./runtime.ts";
export type {
    ApprovalAnswer,
    ApprovalRequest,
    Assessment,
    ConnectorProbeOutcome,
    ExecuteRequest,
    ExecuteResult,
    Runtime,
    RuntimeFolders,
    RuntimeOptions,
    WatchBackendFor,
    WatchKindInfo,
} from "./runtime-types.ts";
export { frozenSection, layered, removedBySection, withoutRemoved } from "./section-defaults.ts";
export { parseSecretReference, SecretError } from "./secret-refs.ts";
export type { SecretBackend, SecretErrorCode } from "./secret-refs.ts";
export { createSecrets } from "./secrets.ts";
export type { ResolveOptions, Secrets, SecretsOptions } from "./secrets.ts";
export { createSignIn } from "./signin.ts";
export type { SignIn, SignInOptions } from "./signin.ts";
export { isObject, oneLine, printable, shortList, stringOf, untilAborted } from "./text.ts";
export { createTransports } from "./transports.ts";
export type { TransportSource, Transports } from "./transports.ts";
export { relayOf, TRANSPORTS_SECTION, validateTransportsSection } from "./transports-section.ts";
export type { RelayTransportConfig } from "./transports-section.ts";
export { createTunnels } from "./tunnels.ts";
export type { Tunnels } from "./tunnels.ts";
export { fitted, framed, newTag, plainLine, untrustedLines } from "./untrusted.ts";
export { accountFor, validateAccounts } from "./accounts.ts";
export type { AccountMap } from "./accounts.ts";
