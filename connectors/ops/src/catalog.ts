// The `ops` section of jig.json: the service catalog. Each service is described once, with the environments it runs in,
// how to deploy there, where it runs and its health address. jig-core checks the section with validateOps when a
// session starts, so the rest of the plugin reads a catalog that is valid.
//
// A call never names a context, a namespace, a release or an address. It names a service and an environment, and this
// catalog says where that is, so nothing outside the catalog can be reached through the tools.
import { NotConfiguredError } from "@clawdbuilder/jig-runtime";
import { checkCi, checkJob } from "./ci/config.ts";
import type { CiConfig } from "./ci/config.ts";
import { checkArtifacts, checkWatch } from "./ci/settings.ts";
import type { ArtifactRule, WatchSettings } from "./ci/settings.ts";
import { checkDeploy } from "./deploy/methods.ts";
import type { DeployConfig } from "./deploy/methods.ts";
import { checkPinned } from "./deploy/pin-config.ts";
import type { PinSource } from "./deploy/pin-config.ts";
import { checkKubernetes } from "./runtime/kubernetes/config.ts";
import type { Target } from "./runtime/kubernetes/config.ts";
import { InputError, isObject, shortList, shown } from "./values.ts";

/** One service in one environment: the part of the catalog a call acts on. */
export interface Environment {
    service: string;
    /**
     * The name in the catalog and in a call. It is also the name that jig-core knows the environment by, so its rules,
     * its masking and the kind (test or production) of the environment come from that name.
     */
    name: string;
    deploy?: DeployConfig;
    /**
     * Where the version of an environment with no `deploy` (production) is pinned, read only: `deploy status` and
     * `deploy plan` read it. An environment with a `pin` deploy is read through that.
     */
    pinned?: PinSource;
    /** The Kubernetes runtime: where the pods are. */
    kubernetes?: Target;
    /** An https address that answers when the service is healthy. */
    health?: string;
    /**
     * The CI job that deploys or checks this environment. It names this environment as its own, so a `ci` call that names
     * the environment acts there, with the rules of that environment.
     */
    job?: CiConfig;
}

export interface Service {
    name: string;
    /** Where the code lives, for finding the CI run of a commit. */
    repo?: string;
    /** The CI system and what to look at in it, for the `ci` tool and for the watch after a push. */
    ci?: CiConfig;
    environments: ReadonlyMap<string, Environment>;
}

export interface Catalog {
    /** By service name. A Map, so that a name such as `constructor` is only ever a name. */
    services: ReadonlyMap<string, Service>;
    /** How CI watches poll, and when every watch gives up, with the defaults filled in. */
    watch: WatchSettings;
    /** When "the artifact is ready", for every watch that passes. */
    artifacts: readonly ArtifactRule[];
    /** Environment variables kubectl and helm get from this process, by name: what a cloud sign-in plugin of a
     *  kubeconfig needs (`AWS_PROFILE`, `CLOUDSDK_CONFIG`). Never a credential. */
    passEnv: readonly string[];
}

const SECTION_FIELDS: ReadonlySet<string> = new Set(["services", "watch", "artifacts", "passEnv"]);
const SERVICE_FIELDS: ReadonlySet<string> = new Set(["repo", "ci", "environments"]);
const ENVIRONMENT_FIELDS: ReadonlySet<string> = new Set(["deploy", "pinned", "runtime", "health", "job"]);
/**
 * The runtimes an environment can have. A new one (Docker Compose, ECS) is a folder beside kubernetes/ and a name here.
 */
const RUNTIMES = ["kubernetes"] as const;

const SERVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const ENVIRONMENT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const REPO = /^[^\s\u0000-\u001f\u007f]{1,200}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_SERVICES = 100;
const MAX_ENVIRONMENTS = 20;
const MAX_HEALTH_CHARS = 500;

const NOT_SET_UP =
    'ops is not set up: add an "ops" section with "services" to jig.json (/jig lists configuration problems)';

export function notSetUp(): NotConfiguredError {
    return new NotConfiguredError(NOT_SET_UP);
}

/**
 * Why an address cannot be a health address, or undefined when it can. It must be an https address, with no user name
 * or password and no fragment. The health check asks this again for every request, whatever the catalog says.
 */
export function healthProblem(address: unknown): string | undefined {
    const notHttps = "must be an https address, such as https://api.staging.example.com/orders/health";
    if (typeof address !== "string" || address.length > MAX_HEALTH_CHARS || CONTROL.test(address)) return notHttps;
    // The URL parser also reads `https:/host` and `https:///host` as a host. An address is written out in full.
    if (!/^https:\/\/[^\s/\\?#]/i.test(address)) return notHttps;
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return notHttps;
    }
    if (url.protocol !== "https:" || url.hostname === "") return notHttps;
    if (url.username !== "" || url.password !== "") return "must not contain a user name or password";
    if (url.hash !== "") return "must not contain a fragment";
    return undefined;
}

function checkRuntime(raw: unknown, at: string, errors: string[]): Omit<Target, "service" | "environment"> | undefined {
    if (!isObject(raw)) {
        errors.push(`${at}: must be an object that names a runtime: ${RUNTIMES.join(" or ")}`);
        return undefined;
    }
    const names = Object.keys(raw);
    const before = errors.length;
    for (const name of names) {
        if (!(RUNTIMES as readonly string[]).includes(name)) {
            errors.push(`${at}.${name}: unknown runtime; the runtimes there are: ${RUNTIMES.join(", ")}`);
        }
    }
    if (names.length === 0) errors.push(`${at}: must name a runtime: ${RUNTIMES.join(" or ")}`);
    if (errors.length > before) return undefined;
    return checkKubernetes(raw.kubernetes, `${at}.kubernetes`, errors);
}

function checkEnvironment(
    service: string,
    name: string,
    raw: unknown,
    at: string,
    errors: string[],
): Environment | undefined {
    if (!isObject(raw)) {
        errors.push(`${at}: must be an object with deploy, pinned, runtime, health or job`);
        return undefined;
    }
    const before = errors.length;
    for (const key of Object.keys(raw)) if (!ENVIRONMENT_FIELDS.has(key)) errors.push(`${at}.${key}: unknown field`);
    const has = ["deploy", "pinned", "runtime", "health", "job"].some((key) => raw[key] !== undefined);
    if (!has) errors.push(`${at}: must have at least one of deploy, pinned, runtime, health and job`);

    const job = raw.job === undefined ? undefined : checkJob(raw.job, `${at}.job`, errors);
    const deploy = raw.deploy === undefined ? undefined : checkDeploy(raw.deploy, `${at}.deploy`, errors);
    const pinned = raw.pinned === undefined ? undefined : checkPinned(raw.pinned, `${at}.pinned`, errors);
    const runtime = raw.runtime === undefined ? undefined : checkRuntime(raw.runtime, `${at}.runtime`, errors);
    let health: string | undefined;
    if (raw.health !== undefined) {
        const problem = healthProblem(raw.health);
        if (problem === undefined) health = raw.health as string;
        else errors.push(`${at}.health: ${problem}`);
    }
    // The two methods that run a command change a cluster, and take the context and the namespace from its runtime.
    // A pin changes a line of a repository, and needs no cluster.
    if (isObject(raw.deploy) && raw.deploy.method !== "pin" && raw.runtime === undefined) {
        errors.push(
            `${at}.deploy: deploys to a Kubernetes cluster, ` +
                "so the environment needs runtime.kubernetes (the context and the namespace)",
        );
    }
    if (raw.deploy !== undefined && raw.pinned !== undefined) {
        errors.push(`${at}.pinned: is for an environment with no deploy; a pin deploy is read through itself`);
    }
    if (deploy?.method === "pin" && deploy.apply === "job" && raw.job === undefined) {
        errors.push(`${at}.deploy.apply: "job" needs the environment's job, which deploys what ${deploy.base} pins`);
    }

    if (errors.length > before) return undefined;
    return {
        service,
        name,
        ...(deploy === undefined ? {} : { deploy }),
        ...(pinned === undefined ? {} : { pinned }),
        ...(runtime === undefined ? {} : { kubernetes: { service, environment: name, ...runtime } }),
        ...(health === undefined ? {} : { health }),
        // The job belongs to this environment: the rules of the environment apply to a call that names it.
        ...(job === undefined ? {} : { job: { ...job, environment: name } }),
    };
}

function checkService(name: string, raw: unknown, at: string, errors: string[]): Service | undefined {
    if (!isObject(raw)) {
        errors.push(`${at}: must be an object with environments`);
        return undefined;
    }
    const before = errors.length;
    for (const key of Object.keys(raw)) if (!SERVICE_FIELDS.has(key)) errors.push(`${at}.${key}: unknown field`);

    let repo: string | undefined;
    if (raw.repo !== undefined) {
        if (typeof raw.repo === "string" && REPO.test(raw.repo)) repo = raw.repo;
        else errors.push(`${at}.repo: must be text of 1 to 200 characters, no white space, such as acme/orders-api`);
    }
    const ci = raw.ci === undefined ? undefined : checkCi(raw.ci, `${at}.ci`, repo, errors);

    const environments = new Map<string, Environment>();
    if (!isObject(raw.environments) || Object.keys(raw.environments).length === 0) {
        const need = raw.environments === undefined ? "required, " : "must be ";
        errors.push(
            `${at}.environments: ${need}an object that maps an environment name to its deploy, runtime and health`,
        );
    } else if (Object.keys(raw.environments).length > MAX_ENVIRONMENTS) {
        errors.push(`${at}.environments: at most ${MAX_ENVIRONMENTS} environments`);
    } else {
        for (const [environment, entry] of Object.entries(raw.environments)) {
            if (!ENVIRONMENT_NAME.test(environment)) {
                errors.push(
                    `${at}.environments: ${shown(environment, 30)} is not a usable environment name ` +
                        "(letters, digits, _ and -)",
                );
                continue;
            }
            const read = checkEnvironment(name, environment, entry, `${at}.environments.${environment}`, errors);
            if (read !== undefined) environments.set(environment, read);
        }
    }

    if (errors.length > before) return undefined;
    return { name, ...(repo === undefined ? {} : { repo }), ...(ci === undefined ? {} : { ci }), environments };
}

/** An environment variable's name. */
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Names that hold a credential, or that change what a program loads or where it looks: never passed on. */
const NOT_PASSED =
    /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION|PRIVATE|APIKEY|_KEY$|_KEY_|^KEY$|_PASS$|^(PATH|HOME|KUBECONFIG|LD_.*|DYLD_.*|NODE_OPTIONS|BASH_ENV|ENV|SHELL|SSL_CERT_.*|HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/i;
export const MAX_PASS_ENV = 20;

/** Whether a name may be in `passEnv`: a watch that was saved with the values is held to the same. */
export const isPassedName = (name: unknown): name is string =>
    typeof name === "string" && VARIABLE.test(name) && !NOT_PASSED.test(name);

/** `passEnv`: names only, each read from this process when kubectl or helm starts. A credential's name is refused. */
function checkPassEnv(raw: unknown, errors: string[]): string[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > MAX_PASS_ENV) {
        errors.push(
            `ops.passEnv: must be a list of at most ${MAX_PASS_ENV} environment variable names, such as ["AWS_PROFILE"]`,
        );
        return [];
    }
    const names: string[] = [];
    for (const [index, name] of raw.entries()) {
        if (typeof name !== "string" || !VARIABLE.test(name)) {
            errors.push(`ops.passEnv[${index}]: must be an environment variable name, such as AWS_PROFILE`);
        } else if (NOT_PASSED.test(name)) {
            errors.push(
                `ops.passEnv[${index}]: ${name} is never passed on: it names a credential, or changes what a program ` +
                    "loads; a cloud sign-in reads its credentials from its own files",
            );
        } else if (!names.includes(name)) {
            names.push(name);
        }
    }
    return names;
}

/**
 * Checks a raw `ops` section and reads it. `errors` name their key; with any error there is no catalog. A misspelt
 * field is an error and not a silent default: `namespce` would otherwise leave a service without its namespace.
 */
export function readOps(raw: unknown): { catalog?: Catalog; errors: string[] } {
    if (!isObject(raw)) return { errors: ["ops: must be an object"] };
    const errors: string[] = [];
    for (const key of Object.keys(raw)) if (!SECTION_FIELDS.has(key)) errors.push(`ops.${key}: unknown field`);

    if (!isObject(raw.services)) {
        const need = raw.services === undefined ? "required, " : "must be ";
        errors.push(`ops.services: ${need}an object that maps a service name to its entry`);
        return { errors };
    }
    const entries = Object.entries(raw.services);
    if (entries.length === 0 || entries.length > MAX_SERVICES) {
        errors.push(`ops.services: must name 1 to ${MAX_SERVICES} services`);
        return { errors };
    }
    const services = new Map<string, Service>();
    for (const [name, entry] of entries) {
        if (!SERVICE_NAME.test(name)) {
            errors.push(
                `ops.services: ${shown(name, 30)} is not a usable service name ` +
                    "(1 to 40 letters, digits, . _ -, starting with a letter or digit)",
            );
            continue;
        }
        const service = checkService(name, entry, `ops.services.${name}`, errors);
        if (service !== undefined) services.set(name, service);
    }
    const watch = checkWatch(raw.watch, errors);
    const artifacts = checkArtifacts(raw.artifacts, errors);
    const passEnv = checkPassEnv(raw.passEnv, errors);
    return errors.length > 0 ? { errors } : { errors, catalog: { services, watch, artifacts, passEnv } };
}

/**
 * Where an object of yours replaces a company's whole, when a company plugin gives defaults for the section: each of
 * these is one choice among several (a CI sign-in of `{ token }` or `{ signIn }`; a deploy by `helm` or by
 * `kubectl-image`), and merging two choices would give a mix that is neither.
 */
export const OPS_REPLACE: readonly string[] = [
    "services.*.ci.auth",
    "services.*.ci.trigger",
    "services.*.environments.*.job.auth",
    "services.*.environments.*.job.trigger",
    "services.*.environments.*.deploy",
];

/** The error messages for a raw section, for `registerSection`. An empty list means the section is valid. */
export function validateOps(raw: unknown): string[] {
    return readOps(raw).errors;
}

/** `orders-api (staging, production), billing (staging)`: what a message offers when a service name is wrong. */
export function describeServices(catalog: Catalog): string {
    return shortList(
        [...catalog.services.values()].map(
            (service) => `${service.name} (${shortList([...service.environments.keys()], 60)})`,
        ),
    );
}

/** The service a call names. A name nobody configured is invalid input, and the message lists the ones there are. */
export function nearestName(raw: string, names: readonly string[]): string | undefined {
    const name = raw.slice(0, 80);
    let best: string | undefined;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of names) {
        let previous = Array.from({ length: name.length + 1 }, (_unused, index) => index);
        for (let right = 1; right <= candidate.length; right++) {
            const next = [right];
            for (let left = 1; left <= name.length; left++) {
                next[left] = Math.min(
                    (previous[left] ?? 0) + 1,
                    (next[left - 1] ?? 0) + 1,
                    (previous[left - 1] ?? 0) + (name[left - 1] === candidate[right - 1] ? 0 : 1),
                );
            }
            previous = next;
        }
        const score = previous[name.length] ?? Infinity;
        if (score < bestScore && score <= Math.max(2, Math.floor(name.length / 3))) {
            best = candidate;
            bestScore = score;
        }
    }
    return best;
}

export function findService(catalog: Catalog, who: string, service: unknown): Service {
    const found = typeof service === "string" ? catalog.services.get(service) : undefined;
    if (found === undefined) {
        const near = typeof service === "string" ? nearestName(service, [...catalog.services.keys()]) : undefined;
        throw new InputError(
            `${who}: no service named ${shown(service, 30)}. Known services: ${describeServices(catalog)}` +
                (near === undefined ? "" : `. Did you mean ${near}?`),
        );
    }
    return found;
}

/** Where an environment's version is pinned: its `pin` deploy, or its read-only `pinned`. Undefined when it has none. */
export function pinOf(env: Environment): PinSource | undefined {
    return env.deploy?.method === "pin" ? env.deploy : env.pinned;
}

/**
 * The service and environment a call names. A name nobody configured is invalid input, and the message lists the ones
 * there are, because the model has no other way to learn them. `who` is the tool, so a message starts with its name.
 */
export function findEnvironment(catalog: Catalog, who: string, service: unknown, environment: unknown): Environment {
    const found = findService(catalog, who, service);
    const target = typeof environment === "string" ? found.environments.get(environment) : undefined;
    if (target === undefined) {
        throw new InputError(
            `${who}: ${found.name} has no environment ${shown(environment, 30)}. ` +
                `Known environments: ${shortList([...found.environments.keys()])}`,
        );
    }
    return target;
}
