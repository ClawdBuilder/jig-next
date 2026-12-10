// Where a Helm chart comes from, and what is in it. A chart is code that helm runs with the person's cluster credentials (its
// templates run at install, and `lookup` and `fail` can read the cluster and write what they read into helm's error), so the
// catalog may name only a chart whose content the agent cannot change: one of a repository or an OCI registry at an exact
// version, or a folder or an archive outside every folder the agent can write. A local chart and the values file are hashed
// into the plan, so a byte changed between the preview and the run makes the plan another one and the run is refused.
import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { untrustedFile } from "../files.ts";
import { InputError, NEUTRAL_CWD, shown } from "../values.ts";
import type { HelmDeploy } from "./helm.ts";

export type ChartKind = "oci" | "repository" | "local";

const OCI = /^oci:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::\d{1,5})?(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})+$/;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}\/[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** The most that is hashed: files, bytes and depth of a chart folder, and the size of a values file. */
const MAX_FILES = 3000;
const MAX_CHART_BYTES = 32 * 1024 * 1024;
const MAX_DEPTH = 12;
const MAX_VALUES_BYTES = 1024 * 1024;

/**
 * What kind of chart a catalog value names, or undefined when it is none of the three: an OCI address, `repo/name`, or an
 * absolute path written without `.` and `..`. A path that is not absolute is never read from a folder of the agent's:
 * helm is started in the root of the filesystem, and a relative path would silently be read from there.
 */
export function chartKind(chart: string): ChartKind | undefined {
    if (OCI.test(chart)) return "oci";
    if (path.isAbsolute(chart)) return path.normalize(chart) === chart ? "local" : undefined;
    return REPOSITORY.test(chart) ? "repository" : undefined;
}

/**
 * Why helm may not be given the chart and the values file of this deploy, or undefined when it may: a chart or a values
 * file the agent could have written, or a repository chart whose name is also a path from where helm is started, which
 * helm reads in place of the repository's.
 */
export function chartProblem(jig: JigApi, config: HelmDeploy, cwd: string | undefined): string | undefined {
    const why = (what: string, file: string): string | undefined => {
        const reason = untrustedFile(jig, file, cwd);
        return reason === undefined
            ? undefined
            : `the ${what} ${JSON.stringify(file.slice(0, 200))} ${reason}: helm runs what is in it with the person's ` +
                  "cluster credentials, so it must be outside every folder the agent can write. Move it and fix the ops catalog";
    };
    const kind = chartKind(config.chart);
    if (kind === "local") {
        const problem = why("chart", config.chart);
        if (problem !== undefined) return problem;
    }
    if (kind === "repository" && existsSync(path.join(NEUTRAL_CWD, config.chart))) {
        return (
            `the chart ${config.chart} is a chart of a repository, but ${path.join(NEUTRAL_CWD, config.chart)} exists, and ` +
            "helm would read that instead. Use the address of the chart or its absolute path, and fix the ops catalog"
        );
    }
    return config.valuesFile === undefined ? undefined : why("values file", config.valuesFile);
}

// ---- what is in them ------------------------------------------------------------------------------------------------

/** A file's path and size, then its bytes, into the hash. A file over `max` bytes is refused, and so is anything but a file. */
function hashFile(hash: Hash, label: string, file: string, max: number): void {
    const stat = lstatSync(file);
    if (!stat.isFile()) throw new InputError(`${label} is not a plain file`);
    if (stat.size > max) throw new InputError(`${label} is larger than ${max / (1024 * 1024)} MiB`);
    hash.update(`${label}\0${stat.size}\0`);
    hash.update(readFileSync(file));
}

interface Budget {
    files: number;
    bytes: number;
}

/** Every file of a chart folder, in sorted order. A link is refused: it could lead out of the folder, to a file the agent writes. */
function hashFolder(hash: Hash, folder: string, from: string, budget: Budget, depth: number): void {
    if (depth > MAX_DEPTH) throw new InputError(`the chart has folders nested deeper than ${MAX_DEPTH}`);
    for (const name of readdirSync(folder).sort()) {
        const file = path.join(folder, name);
        const label = path.relative(from, file).split(path.sep).join("/");
        const stat = lstatSync(file);
        if (stat.isSymbolicLink()) throw new InputError(`the chart holds a symbolic link, ${shown(label, 80)}`);
        if (stat.isDirectory()) {
            hashFolder(hash, file, from, budget, depth + 1);
            continue;
        }
        budget.files++;
        budget.bytes += stat.size;
        if (budget.files > MAX_FILES || budget.bytes > MAX_CHART_BYTES) {
            throw new InputError(
                `the chart holds more than ${MAX_FILES} files or ${MAX_CHART_BYTES / (1024 * 1024)} MiB`,
            );
        }
        hashFile(hash, label, file, MAX_CHART_BYTES);
    }
}

function hashChart(hash: Hash, location: string): void {
    const real = realpathSync(location);
    const stat = lstatSync(real);
    if (stat.isDirectory()) {
        hashFolder(hash, real, real, { files: 0, bytes: 0 }, 0);
    } else if (stat.isFile() && path.extname(location) === ".tgz") {
        hashFile(hash, "chart archive", real, MAX_CHART_BYTES);
    } else {
        throw new InputError("a local chart is a folder or a .tgz file");
    }
}

/**
 * A digest of the local files helm will read: a chart folder or archive, and the values file, as they are now. Undefined
 * when helm reads none (a chart of a repository and no values file). A file that is not there is invalid input that says
 * which, so the catalog can be fixed.
 */
export function filesDigest(config: HelmDeploy): string | undefined {
    const local = chartKind(config.chart) === "local";
    if (!local && config.valuesFile === undefined) return undefined;
    const hash = createHash("sha256");
    let reading = "the chart";
    try {
        if (local) hashChart(hash, config.chart);
        if (config.valuesFile !== undefined) {
            reading = "the values file";
            hashFile(hash, "values", realpathSync(config.valuesFile), MAX_VALUES_BYTES);
        }
    } catch (error) {
        if (error instanceof InputError) throw new InputError(`${reading} cannot be used: ${error.message}`);
        const code = (error as NodeJS.ErrnoException).code ?? "an error";
        throw new InputError(`${reading} could not be read (${code}): fix it in the ops catalog of jig.json (deploy)`);
    }
    return hash.digest("hex");
}
