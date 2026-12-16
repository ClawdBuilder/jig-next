// The packages Jig publishes to npm, and what each must be to go there. Everything else in the workspace is private: it is
// built into these and never installed on its own. `check-runtime-deps` holds their sources to their devDependencies, the
// `check:*` scripts hold their tarballs to `tarballProblems`, and the release publishes them in this order (a package
// before the one that names it: the CLI pins Jig for Pi's version).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ROOT } from "./bundle.mjs";

export const REPOSITORY = "https://github.com/ClawdBuilder/jig-next";

export const PUBLISHED = [
    { name: "@clawdbuilder/jig-pi", folder: "adapters/pi" },
    { name: "@clawdbuilder/jig-claude-code", folder: "adapters/claude-code" },
    { name: "@clawdbuilder/jig-cli", folder: "packages/cli" },
];

export const isPublished = (name) => PUBLISHED.some((one) => one.name === name);

const DEPENDENCY_SECTIONS = ["dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies"];

/** What a published package's package.json must say: where it comes from, that it is public with provenance, and that an
 *  install of it brings nothing (its bundles hold their code) and no sources. */
export function manifestProblems(manifest, folder) {
    const where = `${folder}/package.json`;
    const problems = [];
    if (manifest.private === true) problems.push(`${where} is private`);
    for (const section of DEPENDENCY_SECTIONS) {
        const names = Object.keys(manifest[section] ?? {});
        if (names.length > 0) problems.push(`${where} has ${section} (${names.join(", ")}): its bundles hold them`);
    }
    const files = manifest.files ?? [];
    for (const required of ["dist/**", "README.md", "LICENSE"]) {
        if (!files.includes(required)) problems.push(`${where} files does not list ${required}`);
    }
    for (const entry of files) if (/^src\b/.test(entry)) problems.push(`${where} files ships ${entry}`);
    if (manifest.exports?.["./package.json"] !== "./package.json") {
        problems.push(`${where} exports does not give "./package.json"`);
    }
    const repository = manifest.repository ?? {};
    if (repository.type !== "git" || repository.url !== `git+${REPOSITORY}.git` || repository.directory !== folder) {
        problems.push(
            `${where} repository is not { type: "git", url: "git+${REPOSITORY}.git", directory: "${folder}" }`,
        );
    }
    if (manifest.homepage !== `${REPOSITORY}/tree/main/${folder}#readme`) problems.push(`${where} homepage is wrong`);
    if (manifest.bugs?.url !== `${REPOSITORY}/issues`) problems.push(`${where} bugs is not ${REPOSITORY}/issues`);
    if (!Array.isArray(manifest.keywords) || !manifest.keywords.includes("jig")) {
        problems.push(`${where} keywords does not include "jig"`);
    }
    if (manifest.publishConfig?.access !== "public" || manifest.publishConfig?.provenance !== true) {
        problems.push(`${where} publishConfig is not { access: "public", provenance: true }`);
    }
    if (manifest.license !== "MIT") problems.push(`${where} license is not MIT`);
    return problems;
}

/**
 * What a published package's unpacked tarball must hold: the root LICENSE byte for byte, the bundles' notices, no
 * TypeScript, no tests and no EGM.md, and a package.json that passes `manifestProblems`. `entries` are the tarball's
 * paths, `package/` taken off.
 */
export function tarballProblems(pkgDir, entries, folder, root = ROOT) {
    const problems = [];
    const license = path.join(pkgDir, "LICENSE");
    if (!existsSync(license)) problems.push("LICENSE is not packed");
    else if (!readFileSync(license).equals(readFileSync(path.join(root, "LICENSE")))) {
        problems.push("LICENSE is not the repository's");
    }
    if (!entries.includes("dist/THIRD-PARTY-NOTICES.txt")) problems.push("dist/THIRD-PARTY-NOTICES.txt is not packed");
    for (const entry of entries) {
        if (/\.(?:[cm]?ts|tsx)$/.test(entry)) problems.push(`TypeScript is packed: ${entry}`);
        if (/(?:^|\/)(?:test|src)\//.test(entry) || entry.endsWith("EGM.md")) problems.push(`not for users: ${entry}`);
        // The stand-in for Claude Code that tests and `check:cli` run: never something a user could start by mistake.
        if (/fake-claude/.test(entry)) problems.push(`a test's fake agent is packed: ${entry}`);
        // Nor the one that says what a watch found without looking.
        if (/fake-watch/.test(entry)) problems.push(`a test's fake watch program is packed: ${entry}`);
    }
    const manifest = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
    problems.push(...manifestProblems(manifest, folder));
    return problems;
}

/** The arguments every `check:*` script takes: `--tarball <file>` checks that tarball instead of packing one (the release
 *  checks the very files it will publish), and `--keep` keeps the temporary folder. */
export function checkArguments(args = process.argv.slice(2)) {
    const { values } = parseArgs({ args, options: { tarball: { type: "string" }, keep: { type: "boolean" } } });
    return {
        tarball: values.tarball === undefined ? undefined : path.resolve(values.tarball),
        keep: values.keep === true,
    };
}

/**
 * The tarball of a workspace package: `tarball` when one is given, which must be that package's, or else a new one from
 * `npm pack` (which runs the package's `prepack`, its build) in `packDir`.
 */
export function tarballOf(name, { tarball, packDir, root = ROOT }) {
    if (tarball !== undefined) {
        if (!existsSync(tarball)) throw new Error(`no tarball at ${tarball}`);
        const listed = spawnSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" });
        const manifest = listed.status === 0 ? JSON.parse(listed.stdout) : {};
        if (manifest.name !== name) throw new Error(`${tarball} is ${manifest.name ?? "not a package"}, not ${name}`);
        return tarball;
    }
    const packed = spawnSync("npm", ["pack", `--workspace=${name}`, "--pack-destination", packDir], {
        cwd: root,
        encoding: "utf8",
        timeout: 300_000,
    });
    if (packed.status !== 0) throw new Error(`npm pack of ${name} failed:\n${packed.stdout}${packed.stderr}`);
    const filename = readdirSync(packDir).find((entry) => entry.endsWith(".tgz"));
    if (filename === undefined) throw new Error("npm pack did not write a tarball");
    return path.join(packDir, filename);
}
