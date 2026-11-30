// The checks of the `logs` section of jig.json: where the search backend is, how to sign in to it, and where each
// environment's logs are. What an environment says about where its logs are depends on the kind of backend, so those
// fields are checked by the backend (see backends/).
//
// Jig loads the file and calls `validateLogsSection` when it does. With errors it hands out no section, and the tool
// says it is not configured, so a typo never leaves a search half set up.
//
// A value that is a credential, such as a password, is only ever a reference to a secret (`pass:logs/reader`). An error
// about it never repeats the value: a mistake there may well be the secret itself, pasted by hand.
import { backends } from "./backends/index.ts";
import type { LogBackend } from "./backends/index.ts";
import { unknownField } from "./messages.ts";
import type { BackendType } from "./settings.ts";
import { LONGEST_WINDOW, windowSpan } from "./time.ts";
import { CONTROL, isObject, printable, shown } from "./values.ts";

const MAX_ENVIRONMENTS = 50;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The shape of a secret reference (`pass:...`, `env:...`, `op://...`), without knowing which backends exist. */
const SECRET_REFERENCE = /^[a-z][a-z0-9+.-]*:\S/;
const MAX_NAME_CHARS = 100;

function unknownFields(raw: Record<string, unknown>, known: readonly string[], key: string, errors: string[]): void {
    for (const field of Object.keys(raw)) {
        if (!known.includes(field)) errors.push(unknownField(key, field, known));
    }
}

/**
 * Like `unknownFields`, for the two places where the fields depend on the type of backend: a field that another type
 * uses is not "unknown", and the message names that type so the mistake is easy to see.
 */
function checkFields(
    raw: Record<string, unknown>,
    shared: readonly string[],
    level: "backendFields" | "environmentFields",
    key: string,
    backend: LogBackend,
    errors: string[],
): void {
    for (const field of Object.keys(raw)) {
        if (shared.includes(field) || backend.config[level].includes(field)) continue;
        const owner = Object.values(backends).find((other) => other.config[level].includes(field));
        errors.push(
            owner === undefined
                ? unknownField(key, field, [...shared, ...backend.config[level]])
                : `${key}.${printable(field)} is only used when logs.backend.type is "${owner.type}"`,
        );
    }
}

/**
 * The backend that `logs.backend.type` names. A section without a type is Elasticsearch. A type that is none of ours is
 * an error, and then the fields that depend on the type are not checked, so one mistake is not reported many times.
 */
function backendFor(raw: unknown, errors: string[]): LogBackend | undefined {
    const type = isObject(raw) ? raw.type : undefined;
    if (type === undefined) return backends.elasticsearch;
    if (typeof type === "string" && Object.hasOwn(backends, type)) return backends[type as BackendType];
    const types = Object.keys(backends).map((name) => `"${name}"`);
    errors.push(`logs.backend.type must be ${types.join(" or ")}`);
    return undefined;
}

/** The name of a transport or a sign-in service: text, as it was registered or declared. */
function isServiceName(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.trim() === value &&
        value.length > 0 &&
        value.length <= MAX_NAME_CHARS &&
        !CONTROL.test(value)
    );
}

/** The backend's address. A direct request carries a credential, so it must be https; a transport signs in itself. */
function checkUrl(value: unknown, key: string, secure: boolean, example: string, errors: string[]): void {
    if (typeof value !== "string" || value === "") {
        errors.push(`${key} must be the address of the search backend, such as ${example}`);
        return;
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        errors.push(`${key} is not a valid address`);
        return;
    }
    // The address is never repeated below: a user name and password in it are credentials.
    if (url.protocol !== "https:" && (secure || url.protocol !== "http:")) {
        const allowed = secure ? "https://, because a credential travels with every request" : "http:// or https://";
        errors.push(`${key} must start with ${allowed}`);
    }
    if (url.username !== "" || url.password !== "") {
        errors.push(`${key} must not hold a user name or password: put them in backend.auth`);
    }
    if (url.search !== "" || url.hash !== "")
        errors.push(`${key} must not have a query string or a fragment: the index is added to it`);
}

function checkReference(value: unknown, key: string, errors: string[]): void {
    if (typeof value !== "string" || value.length > 500 || !SECRET_REFERENCE.test(value)) {
        errors.push(`${key} must be a secret reference such as pass:logs/reader, never the secret itself`);
    }
}

function checkAuth(raw: unknown, errors: string[]): void {
    const key = "logs.backend.auth";
    if (!isObject(raw)) {
        errors.push(`${key} must be an object`);
        return;
    }
    unknownFields(raw, ["username", "password", "apiKey", "token", "signIn"], key, errors);
    const kinds = [
        ...(raw.username !== undefined || raw.password !== undefined ? ["username with password"] : []),
        ...(raw.apiKey !== undefined ? ["apiKey"] : []),
        ...(raw.token !== undefined ? ["token"] : []),
        ...(raw.signIn !== undefined ? ["signIn"] : []),
    ];
    if (kinds.length !== 1) {
        const found = kinds.length === 0 ? "none" : kinds.join(", ");
        errors.push(`${key} needs exactly one of username with password, apiKey, token and signIn (found ${found})`);
        return;
    }
    if (raw.username !== undefined || raw.password !== undefined) {
        // A colon would end the user name early in the `user:password` that basic sign-in sends.
        if (
            typeof raw.username !== "string" ||
            raw.username === "" ||
            raw.username.includes(":") ||
            CONTROL.test(raw.username)
        ) {
            errors.push(`${key}.username must be a user name: text without a colon`);
        }
        checkReference(raw.password, `${key}.password`, errors);
    } else if (raw.apiKey !== undefined) {
        checkReference(raw.apiKey, `${key}.apiKey`, errors);
    } else if (raw.token !== undefined) {
        checkReference(raw.token, `${key}.token`, errors);
    } else if (!isServiceName(raw.signIn)) {
        errors.push(`${key}.signIn must be the name of a sign-in service`);
    }
}

function checkBackend(raw: unknown, backend: LogBackend | undefined, errors: string[]): void {
    if (!isObject(raw)) {
        errors.push("logs.backend must be an object");
        return;
    }
    if (backend !== undefined) {
        checkFields(raw, ["type", "url", "auth", "transport"], "backendFields", "logs.backend", backend, errors);
        backend.checkBackendFields?.(raw, "logs.backend", errors);
    }
    const viaTransport = raw.transport !== undefined;
    const example = (backend ?? backends.elasticsearch).config.exampleUrl;
    checkUrl(raw.url, "logs.backend.url", !viaTransport, example, errors);
    if (viaTransport) {
        if (!isServiceName(raw.transport)) errors.push("logs.backend.transport must be the name of a transport");
        if (raw.auth !== undefined)
            errors.push("logs.backend.auth cannot be used with transport: the transport signs the request in");
    } else if (raw.auth === undefined) {
        errors.push(
            "logs.backend needs auth (username with password, apiKey, token or signIn), " +
                "or a transport that signs the request in",
        );
    } else {
        checkAuth(raw.auth, errors);
    }
}

function checkEnvironment(raw: unknown, key: string, backend: LogBackend, errors: string[]): void {
    if (!isObject(raw)) {
        errors.push(`${key} must be an object with at least ${backend.config.needs}`);
        return;
    }
    checkFields(raw, ["jigEnvironment"], "environmentFields", key, backend, errors);
    backend.checkEnvironmentFields(raw, key, errors);
    if (
        raw.jigEnvironment !== undefined &&
        (typeof raw.jigEnvironment !== "string" || !NAME.test(raw.jigEnvironment))
    ) {
        errors.push(`${key}.jigEnvironment must be the name of a Jig environment`);
    } else if (raw.jigEnvironment === "local") {
        errors.push(`${key}.jigEnvironment: logs are a remote system, so this cannot be local`);
    }
}

function checkEnvironments(raw: unknown, backend: LogBackend | undefined, errors: string[]): void {
    if (!isObject(raw)) {
        errors.push("logs.environments must be an object that maps an environment name to its settings");
        return;
    }
    const names = Object.keys(raw);
    if (names.length === 0) errors.push("logs.environments needs at least one environment");
    if (names.length > MAX_ENVIRONMENTS)
        errors.push(`logs.environments may hold at most ${MAX_ENVIRONMENTS} environments`);
    for (const name of names.slice(0, MAX_ENVIRONMENTS)) {
        if (!NAME.test(name)) {
            errors.push(
                `logs.environments: ${shown(name)} is not a usable name: use letters, digits and . _ -, at most 64`,
            );
        } else if (name === "local") {
            errors.push(
                `logs.environments.${name}: logs are a remote system, so the environment cannot be local; use a defined name such as staging`,
            );
        } else if (backend !== undefined) {
            checkEnvironment(raw[name], `logs.environments.${name}`, backend, errors);
        }
    }
}

/** `timeoutSeconds` is a whole number from 5 to 120; 30 when absent. */
export function checkTimeoutSeconds(raw: unknown, errors: string[]): number {
    if (raw === undefined) return 30;
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 5 || raw > 120) {
        errors.push("logs.timeoutSeconds: must be a whole number of seconds from 5 to 120");
        return 30;
    }
    return raw;
}

/** `maxWindow` is written like the tool's `window`. The value is not repeated, as no value in this section is. */
function checkMaxWindow(raw: unknown, errors: string[]): void {
    const span = typeof raw === "string" ? windowSpan(raw) : undefined;
    if (span === undefined || span < LONGEST_WINDOW.min || span > LONGEST_WINDOW.max) {
        errors.push("logs.maxWindow must be a whole number and m, h or d, from 1h to 90d, such as 30d");
    }
}

/** The error messages for a `logs` section, each naming the key. Empty when the section is fine. */
export function validateLogsSection(raw: unknown): string[] {
    if (!isObject(raw)) return ["logs must be an object"];
    const errors: string[] = [];
    unknownFields(raw, ["backend", "environments", "maxWindow", "timeoutSeconds"], "logs", errors);
    const backend = backendFor(raw.backend, errors);
    if (raw.backend === undefined) errors.push("logs.backend is needed: where the search backend is");
    else checkBackend(raw.backend, backend, errors);
    if (raw.environments === undefined) errors.push("logs.environments is needed: at least one environment to search");
    else checkEnvironments(raw.environments, backend, errors);
    if (raw.maxWindow !== undefined) checkMaxWindow(raw.maxWindow, errors);
    checkTimeoutSeconds(raw.timeoutSeconds, errors);
    return errors;
}
