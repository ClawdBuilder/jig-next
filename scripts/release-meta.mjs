// What a release publishes, from its tag: the version and npm's dist-tag. The release workflow runs it first, and stops
// on anything it does not like:
//   - the tag is `v<version>` and the version is exact (scripts/check-pinned-deps.mjs, EXACT);
//   - every package that states a version states that one (scripts/check-versions.mjs);
//   - the tag's commit is on the default branch, so that nothing unreviewed ships (`--branch`, from git, when given).
// The dist-tag: a plain version goes to `latest`, `-beta.N` to `beta`, `-rc.N` to `next`; any other prerelease is
// refused, so a prerelease never becomes what `npm install` gives.
// With --summarize, it checks the tarballs a release built instead (`summarize`) and prints their table.
//   node scripts/release-meta.mjs --tag v0.2.0-beta.1 [--branch origin/main] [--github-output <file>]
//   node scripts/release-meta.mjs --summarize <folder> --version 0.2.0-beta.1
import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { EXACT } from "./check-pinned-deps.mjs";
import { check } from "./check-versions.mjs";
import { PUBLISHED } from "./published.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export class ReleaseError extends Error {
    name = "ReleaseError";
}

/** The dist-tag a version is published under. Throws for a version that is not exact, or a prerelease of another kind. */
export function distTagOf(version) {
    if (!EXACT.test(version))
        throw new ReleaseError(`${version} is not an exact version, such as 1.2.3 or 1.2.3-beta.1`);
    const prerelease = version.includes("-") ? version.slice(version.indexOf("-") + 1) : undefined;
    if (prerelease === undefined) return "latest";
    if (/^beta\.(?:0|[1-9]\d*)$/.test(prerelease)) return "beta";
    if (/^rc\.(?:0|[1-9]\d*)$/.test(prerelease)) return "next";
    throw new ReleaseError(
        `${version} is a prerelease of a kind the release does not publish: name it -beta.N (dist-tag beta) or -rc.N (next)`,
    );
}

/** The version a tag names: `v1.2.3` names 1.2.3. */
export function versionOfTag(tag) {
    const name = tag.replace(/^refs\/tags\//, "");
    if (!name.startsWith("v")) throw new ReleaseError(`the tag ${name} does not start with v, as in v1.2.3`);
    return name.slice(1);
}

/** Whether `commit` is reachable from `branch`, from git in `root`. */
export function isReachable(commit, branch, root = ROOT) {
    const result = spawnSync("git", ["merge-base", "--is-ancestor", commit, branch], { cwd: root, encoding: "utf8" });
    if (result.status === 0) return true;
    if (result.status === 1) return false;
    throw new ReleaseError(`git merge-base failed: ${(result.stderr ?? "").trim() || result.error?.message}`);
}

/**
 * Everything the release needs to know, or a ReleaseError saying why it must not go on: the version from the tag, that
 * the repository states it everywhere, its dist-tag, and the packages in the order they are published.
 */
export function releaseMeta({ tag, branch, commit = "HEAD", root = ROOT, versions = check }) {
    const version = versionOfTag(tag);
    const distTag = distTagOf(version);
    const stated = versions(root);
    if (stated.version !== version) {
        throw new ReleaseError(
            `the tag says ${version}, and package.json says ${stated.version}: run scripts/set-version.mjs`,
        );
    }
    if (stated.problems.length > 0) {
        throw new ReleaseError(`the version is not the same everywhere:\n  ${stated.problems.join("\n  ")}`);
    }
    if (branch !== undefined && !isReachable(commit, branch, root)) {
        throw new ReleaseError(`${commit} is not on ${branch}: tag a commit that was merged there`);
    }
    return { version, distTag, prerelease: distTag !== "latest", packages: PUBLISHED.map((one) => one.name) };
}

/**
 * The tarballs a release built, checked and summed up: `dir` holds each one with `<file>.json` (what `npm pack --dry-run
 * --json <file>` says of it) and `SHA256SUMS`. They must be the published packages, each once, at `version`. Gives a
 * Markdown table for the run's summary.
 */
export function summarize(dir, version) {
    const tarballs = readdirSync(dir)
        .filter((name) => name.endsWith(".tgz"))
        .sort();
    const sums = new Map(
        readFileSync(path.join(dir, "SHA256SUMS"), "utf8")
            .trim()
            .split("\n")
            .map((line) => line.trim().split(/\s+\*?/))
            .map(([sum, name]) => [name, sum]),
    );
    const rows = tarballs.map((tarball) => {
        const [packed] = JSON.parse(readFileSync(path.join(dir, `${tarball}.json`), "utf8"));
        const sum = sums.get(tarball);
        if (sum === undefined) throw new ReleaseError(`SHA256SUMS has no line for ${tarball}`);
        return {
            tarball,
            name: packed.name,
            version: packed.version,
            files: packed.entryCount,
            size: packed.size,
            unpacked: packed.unpackedSize,
            sum,
        };
    });
    const names = rows.map((row) => row.name).sort();
    const wanted = PUBLISHED.map((one) => one.name).sort();
    if (JSON.stringify(names) !== JSON.stringify(wanted)) {
        throw new ReleaseError(`the tarballs are ${names.join(", ") || "none"}, not ${wanted.join(", ")}`);
    }
    const stray = rows.filter((row) => row.version !== version);
    if (stray.length > 0) {
        throw new ReleaseError(`not at ${version}: ${stray.map((row) => `${row.name}@${row.version}`).join(", ")}`);
    }
    const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;
    return [
        `### Tarballs for ${version}`,
        "",
        "| Package | Files | Packed | Unpacked | SHA-256 |",
        "| --- | ---: | ---: | ---: | --- |",
        ...rows.map(
            (row) => `| \`${row.name}\` | ${row.files} | ${kib(row.size)} | ${kib(row.unpacked)} | \`${row.sum}\` |`,
        ),
        "",
    ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({
        options: {
            tag: { type: "string" },
            branch: { type: "string" },
            "github-output": { type: "string" },
            summarize: { type: "string" },
            version: { type: "string" },
        },
    });
    try {
        if (values.summarize !== undefined) {
            if (values.version === undefined) throw new ReleaseError("--summarize needs --version");
            console.log(summarize(values.summarize, values.version));
            process.exit(0);
        }
        if (values.tag === undefined) throw new ReleaseError("--tag is required, as in --tag v1.2.3");
        const meta = releaseMeta({
            tag: values.tag,
            ...(values.branch === undefined ? {} : { branch: values.branch }),
        });
        if (values["github-output"] !== undefined) {
            appendFileSync(
                values["github-output"],
                `version=${meta.version}\ndist_tag=${meta.distTag}\nprerelease=${meta.prerelease}\n`,
            );
        }
        console.log(JSON.stringify(meta));
    } catch (error) {
        console.error(`release: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}
