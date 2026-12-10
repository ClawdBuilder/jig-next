// The Helm deploy method: `helm upgrade --install` to deploy a version, `helm rollback` to go back to the revision before.
// This is also the only module that builds helm arguments and starts helm.
//
// The release, the chart (with its version, when it is not a local one), the values file and the `--set` pairs come from the
// catalog; the context and the namespace from the environment's Kubernetes runtime; the version from a call, after it was
// checked to be an image tag. Nothing else reaches the command line, and helm is started from an argument list, never a
// shell. A chart and a values file are code and configuration that helm runs with the person's credentials, so where they
// may come from is decided here and in chart.ts.
import path from "node:path";
import type { RunResult } from "@clawdbuilder/jig-protocol";
import type { Target } from "../runtime/kubernetes/config.ts";
import { explain } from "../runtime/kubernetes/failure.ts";
import { kubeconfigFlag, wasCut } from "../runtime/kubernetes/kubectl.ts";
import type { Kube } from "../runtime/kubernetes/kubectl.ts";
import { checkPattern, isObject, NEUTRAL_CWD, objects, str } from "../values.ts";
import { chartKind, filesDigest } from "./chart.ts";
import type { ChartKind } from "./chart.ts";
import type { Command, Deployer, Rollback } from "./command.ts";

export interface HelmDeploy {
    method: "helm";
    release: string;
    /** A chart of a repository such as `acme/orders-api`, an OCI address, or the absolute path of a folder or a .tgz file. */
    chart: string;
    /** The exact version of a chart of a repository or an OCI address, which helm is told with `--version`. */
    chartVersion?: string;
    /** The absolute path of a values file. */
    valuesFile?: string;
    /** `--set` pairs, in the order the catalog gives them. */
    set: ReadonlyArray<readonly [key: string, value: string]>;
}

const FIELDS: ReadonlySet<string> = new Set(["method", "release", "chart", "chartVersion", "valuesFile", "set"]);
/** Helm's own rule for a release name: lower case letters, digits and `-`, 53 characters at most. */
const RELEASE = /^[a-z0-9]([-a-z0-9]{0,51}[a-z0-9])?$/;
/** A path or an address: no white space, no control character, and not something helm would read as a flag. */
const LOCATION = /^[^\s-]\S{0,299}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const SET_KEY = /^[A-Za-z_][A-Za-z0-9_.[\]\\-]{0,99}$/;
/** An exact chart version, as semantic versioning writes one: never a range such as `^1.2`, which picks the newest. */
const CHART_VERSION =
    /^v?\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,40})?(?:\+[0-9A-Za-z][0-9A-Za-z.-]{0,40})?$/;
/**
 * Helm splits `--set` on commas and reads braces and backslashes, so a value that holds none of them is what it says.
 */
const SET_VALUE = /^[A-Za-z0-9._:/@+%~=-]{0,200}$/;
const MAX_SET = 20;
/** The key the deploy sets from the version, so that the catalog cannot set it to something else. */
const VERSION_KEY = "image.tag";

const CHART_HELP =
    "an OCI address such as oci://registry.example.com/charts/orders-api, a chart of a repository such as " +
    "acme/orders-api (with chartVersion), or the absolute path of a chart folder or a .tgz file";

function checkChart(value: unknown, key: string, errors: string[]): { chart: string; kind: ChartKind } | undefined {
    if (value === undefined) {
        errors.push(`${key}: required, the chart: ${CHART_HELP}`);
        return undefined;
    }
    const kind =
        typeof value === "string" && LOCATION.test(value) && !CONTROL.test(value) ? chartKind(value) : undefined;
    if (typeof value === "string" && kind !== undefined) return { chart: value, kind };
    errors.push(`${key}: must be the chart: ${CHART_HELP}`);
    return undefined;
}

/** A chart of a repository or an address has an exact version, which the fingerprint holds; a local one has its own bytes. */
function checkChartVersion(
    value: unknown,
    kind: ChartKind | undefined,
    key: string,
    errors: string[],
): string | undefined {
    if (kind === undefined) return undefined;
    if (kind === "local") {
        if (value !== undefined) errors.push(`${key}: a local chart has its version in itself: leave chartVersion out`);
        return undefined;
    }
    const what = "the exact version of the chart, such as 1.4.0 (a range would deploy whatever is newest when it runs)";
    if (value === undefined) {
        errors.push(`${key}: required for a chart of a repository or an address, ${what}`);
    } else if (typeof value === "string" && CHART_VERSION.test(value)) {
        return value;
    } else {
        errors.push(`${key}: must be ${what}`);
    }
    return undefined;
}

/** A values file is read as configuration by helm: an absolute path, so that it is never read from where the agent works. */
function checkValuesFile(value: unknown, key: string, errors: string[]): string | undefined {
    if (typeof value === "string" && LOCATION.test(value) && !CONTROL.test(value) && path.isAbsolute(value))
        return value;
    errors.push(
        `${key}: must be the absolute path of a values file, outside every folder the agent can write, ` +
            "up to 300 characters with no white space",
    );
    return undefined;
}

/** A value of the catalog as the text helm gets, or undefined when it is not a number, a boolean or text. */
function scalarText(value: unknown): string | undefined {
    if (typeof value === "string" || typeof value === "boolean") return String(value);
    return typeof value === "number" && Number.isFinite(value) ? String(value) : undefined;
}

function checkSet(raw: unknown, key: string, errors: string[]): Array<[string, string]> | undefined {
    if (!isObject(raw)) {
        errors.push(`${key}: must be an object of Helm values, such as { "replicaCount": 2 }`);
        return undefined;
    }
    const entries = Object.entries(raw);
    if (entries.length > MAX_SET) {
        errors.push(`${key}: at most ${MAX_SET} values`);
        return undefined;
    }
    const before = errors.length;
    const pairs: Array<[string, string]> = [];
    for (const [name, value] of entries) {
        const text = scalarText(value);
        if (name === VERSION_KEY) {
            errors.push(`${key}.${name}: the deploy sets this from the version it is given, so it cannot be set here`);
        } else if (!SET_KEY.test(name)) {
            errors.push(`${key}: ${JSON.stringify(name.slice(0, 30))} is not a usable Helm value name`);
        } else if (text?.toLowerCase() === "null") {
            errors.push(
                `${key}.${name}: "null" is not a value here: helm reads it as no value at all, so the chart's own default would apply`,
            );
        } else if (text === undefined || !SET_VALUE.test(text)) {
            errors.push(
                `${key}.${name}: must be a number, a boolean or text of letters, digits and . _ : / @ + % ~ = - ` +
                    "(up to 200)",
            );
        } else {
            pairs.push([name, text]);
        }
    }
    return errors.length > before ? undefined : pairs;
}

/** Checks the `deploy` object of a Helm environment. The catalog has seen that its `method` is `helm`. */
export function checkHelm(raw: Record<string, unknown>, at: string, errors: string[]): HelmDeploy | undefined {
    const before = errors.length;
    for (const key of Object.keys(raw)) if (!FIELDS.has(key)) errors.push(`${at}.${key}: unknown field`);

    const release = checkPattern(
        raw.release,
        RELEASE,
        `${at}.release`,
        "a Helm release name: lower case letters, digits and -, up to 53 characters, such as orders-api",
        errors,
    );
    const chart = checkChart(raw.chart, `${at}.chart`, errors);
    const chartVersion = checkChartVersion(raw.chartVersion, chart?.kind, `${at}.chartVersion`, errors);
    const valuesFile =
        raw.valuesFile === undefined ? undefined : checkValuesFile(raw.valuesFile, `${at}.valuesFile`, errors);
    const set = raw.set === undefined ? [] : checkSet(raw.set, `${at}.set`, errors);

    if (errors.length > before || release === undefined || chart === undefined || set === undefined) return undefined;
    return {
        method: "helm",
        release,
        chart: chart.chart,
        ...(chartVersion === undefined ? {} : { chartVersion }),
        ...(valuesFile === undefined ? {} : { valuesFile }),
        set,
    };
}

// ---- the commands ---------------------------------------------------------------------------------------------------

/**
 * `helm upgrade --install`. The version goes in with `--set-string`, which keeps it text: `--set` would read `null` as no
 * value (the chart would deploy its own default) and `true` as a boolean. helm applies `--set-string` after every `--set`,
 * so nothing the catalog sets can win. A chart of a repository or an address is deployed at the version the catalog names.
 */
export function upgradeArgs(config: HelmDeploy, target: Target, version: string): string[] {
    return [
        "upgrade",
        "--install",
        config.release,
        config.chart,
        "--kube-context",
        target.context,
        "--namespace",
        target.namespace,
        ...(config.chartVersion === undefined ? [] : ["--version", config.chartVersion]),
        ...(config.valuesFile === undefined ? [] : ["--values", config.valuesFile]),
        ...config.set.flatMap(([key, value]) => ["--set", `${key}=${value}`]),
        "--set-string",
        `${VERSION_KEY}=${version}`,
        "--wait=false",
    ];
}

/** `helm rollback` to a revision it names, so that it goes where the plan said and not to what is "previous" when it runs. */
export function rollbackArgs(config: HelmDeploy, target: Target, revision: number): string[] {
    return [
        "rollback",
        config.release,
        String(revision),
        "--kube-context",
        target.context,
        "--namespace",
        target.namespace,
    ];
}

/** The last two revisions, oldest first. */
function historyArgs(config: HelmDeploy, target: Target): string[] {
    return [
        "history",
        config.release,
        "--kube-context",
        target.context,
        "--namespace",
        target.namespace,
        "--max",
        "2",
        "-o",
        "json",
    ];
}

/** The values a revision ran with, the chart's defaults included. */
function valuesArgs(config: HelmDeploy, target: Target, revision: number): string[] {
    return [
        "get",
        "values",
        config.release,
        "--revision",
        String(revision),
        "--all",
        "-o",
        "json",
        "--kube-context",
        target.context,
        "--namespace",
        target.namespace,
    ];
}

// ---- starting helm --------------------------------------------------------------------------------------------------

/** How long and how much one helm command may take. */
export interface HelmLimits {
    timeoutMs: number;
    maxBytes: number;
    /** What the cut keeps: both ends, for a change that prints progress and then the outcome. */
    keep?: "both";
}

export const HELM_READ: HelmLimits = { timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 };
/**
 * Long enough for helm's own five minutes for hooks, so that
 * it is helm that gives up and not this plugin that kills it.
 */
export const HELM_CHANGE: HelmLimits = { timeoutMs: 6 * 60_000, maxBytes: 1024 * 1024, keep: "both" };

/** The helm commands that can be started: the two that change a release, and the two that read its history. */
function allowed(args: readonly string[]): boolean {
    const [command, next] = args;
    return (
        (command === "upgrade" && next === "--install") ||
        command === "rollback" ||
        command === "history" ||
        (command === "get" && next === "values")
    );
}

/** Starts helm and returns what it did, a timeout included: for a change that means the outcome is unknown. */
export async function startHelm(kube: Kube, args: readonly string[], limits: HelmLimits): Promise<RunResult> {
    if (!allowed(args)) {
        throw new Error(
            `helm ${args.slice(0, 2).join(" ")} is not allowed: ` +
                "the tools run only upgrade --install, rollback, history and get values",
        );
    }
    return kube.jig.exec.run("helm", [...args, ...kubeconfigFlag(kube)], {
        cwd: NEUTRAL_CWD,
        timeoutMs: limits.timeoutMs,
        signal: kube.signal,
        maxOutputBytes: limits.maxBytes,
        ...(limits.keep === undefined ? {} : { keep: limits.keep }),
        env: { ...kube.env },
    });
}

/** The JSON a helm read prints, parsed. A failure is one line that says what to do. */
async function readHelmJson(kube: Kube, args: readonly string[]): Promise<unknown> {
    const what = `helm ${args[0]}`;
    const result = await startHelm(kube, args, HELM_READ);
    if (result.timedOut) {
        throw new Error(`${what} timed out after ${HELM_READ.timeoutMs / 1000} s: the cluster is slow or unreachable`);
    }
    if (result.code !== 0) throw explain(result.stderr, result.code, what, kube.target);
    try {
        return JSON.parse(result.stdout);
    } catch {
        const why = wasCut(result.stdout, HELM_READ.maxBytes)
            ? `its answer is longer than ${HELM_READ.maxBytes / (1024 * 1024)} MiB`
            : "it printed no JSON";
        throw new Error(`${what} could not be read: ${why}`);
    }
}

// ---- the method -----------------------------------------------------------------------------------------------------

/** The image tag a revision ran with, from its values: `image.tag`. */
function versionOf(values: unknown): string | undefined {
    const image = isObject(values) ? values.image : undefined;
    const tag = isObject(image) ? image.tag : undefined;
    return typeof tag === "number" ? String(tag) : str(tag);
}

export function helmDeployer(config: HelmDeploy): Deployer {
    return {
        method: "helm",

        async deploy(kube, version): Promise<Command> {
            const files = filesDigest(config);
            return {
                program: "helm",
                args: upgradeArgs(config, kube.target, version),
                ...(files === undefined ? {} : { files }),
            };
        },

        async rollback(kube): Promise<Rollback> {
            const history = objects(await readHelmJson(kube, historyArgs(config, kube.target)))
                .map((entry) => ({ revision: typeof entry.revision === "number" ? entry.revision : 0 }))
                .sort((a, b) => a.revision - b.revision);
            const previous = history.length < 2 ? undefined : history[history.length - 2];
            if (previous === undefined || previous.revision < 1) {
                throw new Error(
                    `The Helm release ${config.release} has one revision, so there is nothing to go back to`,
                );
            }
            // The values say what the revision ran. A chart that does not take the version as image.tag shows none.
            const values = await readHelmJson(kube, valuesArgs(config, kube.target, previous.revision));
            return {
                command: { program: "helm", args: rollbackArgs(config, kube.target, previous.revision) },
                revision: `revision ${previous.revision}`,
                number: previous.revision,
                version: versionOf(values),
            };
        },
    };
}
