// THIRD-PARTY-NOTICES.txt for a bundle, made from what esbuild says went into it (its metafile): every npm package whose
// code is in the bundle, with its license text and any NOTICE file it ships (Apache-2.0 asks for that), as their licenses
// require of a redistribution. Nothing is listed by hand, so the file cannot fall behind the bundle.
//
// A package that ships no license file needs one in scripts/notices-overrides/<name>@<version>.txt (a scoped name with "+"
// for its "/"), taken from its upstream repository: the exact version, so a new version is read again. A license that is
// not in ALLOWED_LICENSES fails the build: a dependency that changed to a copyleft or unknown license must be looked at.
// The pages (`web/dist` of the UI and of review) are built by Vite, with packages that are not installed here; their notices
// are committed files, added with `extra`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { packageDirsOf, ROOT } from "./bundle.mjs";

export const OVERRIDES = path.join(ROOT, "scripts/notices-overrides");
/** The licenses a bundled package may have. Fonts (OFL-1.1) come only with the pages, in their committed notices. */
export const ALLOWED_LICENSES = ["0BSD", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MIT"];

const RULE = "=".repeat(78);
const THIN = "-".repeat(78);
const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:[.\-_].*)?$/i;
const NOTICE_FILE = /^notice(?:[.\-_].*)?$/i;

/** Whether an SPDX expression is allowed: one id, or ids joined by OR (one of them) or AND (all of them). */
export function licenseAllowed(expression, allowed = ALLOWED_LICENSES) {
    if (typeof expression !== "string" || expression.trim() === "") return false;
    const text = expression.trim().replace(/^\((.*)\)$/, "$1");
    if (/ OR /.test(text)) return text.split(/ OR /).some((one) => licenseAllowed(one, allowed));
    if (/ AND /.test(text)) return text.split(/ AND /).every((one) => licenseAllowed(one, allowed));
    return allowed.includes(text);
}

/** The license a package.json states: `license`, its older object form, or the `licenses` list. */
function licenseOf(manifest) {
    if (typeof manifest.license === "string") return manifest.license;
    if (typeof manifest.license?.type === "string") return manifest.license.type;
    if (Array.isArray(manifest.licenses)) {
        const types = manifest.licenses.map((one) => one?.type).filter((type) => typeof type === "string");
        return types.length === 0 ? undefined : types.join(" OR ");
    }
    return undefined;
}

/** The npm packages whose files went into the bundles of these metafiles, by folder, in name order. */
export function bundledPackages(metafiles, root = ROOT) {
    const dirs = new Set(metafiles.flatMap((metafile) => packageDirsOf(metafile, root)));
    return [...dirs]
        .map((dir) => {
            const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
            return { dir, name: manifest.name, version: manifest.version, license: licenseOf(manifest) };
        })
        .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

const textsIn = (dir, pattern) =>
    readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && pattern.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .map((name) => readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n").trim());

/** The file that stands in for a package's missing license file. */
export const overrideFile = (name, version, dir = OVERRIDES) =>
    path.join(dir, `${name.replace("/", "+")}@${version}.txt`);

/**
 * The notices for the bundles of `metafiles`: a list of the packages, then each one's license and NOTICE files, then each
 * `extra` file as it is (`{ title, file }`, such as a page's committed notices). Throws, naming every package at fault,
 * when a license is not allowed or no license text can be found.
 */
export function collectNotices({ title, metafiles, extra = [], root = ROOT, overrides = OVERRIDES, allowed }) {
    const packages = bundledPackages(metafiles, root);
    const problems = [];
    const sections = [];
    for (const one of packages) {
        const where = `${one.name}@${one.version}`;
        if (!licenseAllowed(one.license, allowed)) {
            problems.push(`${where} is under ${JSON.stringify(one.license ?? null)}, which is not an allowed license`);
            continue;
        }
        let licenses = textsIn(one.dir, LICENSE_FILE);
        if (licenses.length === 0) {
            const stand = overrideFile(one.name, one.version, overrides);
            if (!existsSync(stand)) {
                problems.push(`${where} ships no license file: put its text in ${path.relative(root, stand)}`);
                continue;
            }
            licenses = [readFileSync(stand, "utf8").trim()];
        }
        const notices = textsIn(one.dir, NOTICE_FILE);
        sections.push(
            [
                RULE,
                `${one.name} ${one.version}  (${one.license})`,
                THIN,
                "",
                ...licenses.flatMap((text) => [text, ""]),
                ...notices.flatMap((text) => ["NOTICE", "", text, ""]),
            ].join("\n"),
        );
    }
    if (problems.length > 0) {
        throw new Error(`the third-party notices for ${title} cannot be written:\n  ${problems.join("\n  ")}`);
    }
    const list =
        packages.length === 0 ? ["  (none)"] : packages.map((one) => `  ${one.name} ${one.version}  (${one.license})`);
    const head = [
        `Third-party notices for ${title}`,
        RULE,
        "",
        "These files hold the code of the npm packages listed below. Each one is redistributed under its own license,",
        "reproduced in full in this file as those licenses require, with any NOTICE file the package ships. Jig itself is",
        "under the MIT License, in the LICENSE file of this package.",
        "",
        "Packages",
        "--------",
        "",
        ...list,
        "",
        ...(extra.length === 0
            ? []
            : ["Also in this file, as they were built:", ...extra.map((one) => `  ${one.title}`), ""]),
    ].join("\n");
    const extras = extra.map((one) =>
        [RULE, one.title, RULE, "", readFileSync(one.file, "utf8").replace(/\r\n/g, "\n").trim(), ""].join("\n"),
    );
    return `${[head, ...sections, ...extras].join("\n")}\n`;
}

/** The packages a committed notices file lists in its "Packages" section, as `{ name, version }`. */
export function listedPackages(text) {
    const at = text.indexOf("\nPackages\n--------\n");
    if (at < 0) return [];
    const listed = [];
    for (const line of text.slice(at).split("\n").slice(4)) {
        const match = /^ {2}(\S+) (\d\S*) {2}\(/.exec(line);
        if (match === null) break;
        listed.push({ name: match[1], version: match[2] });
    }
    return listed;
}

/**
 * The problems of a committed notices file against the package-lock.json of the page it is for: a listed package at
 * another version than the page is built with, or a package in `required` that is not listed.
 */
export function noticesDrift(noticesFile, lockFile, required = []) {
    const listed = listedPackages(readFileSync(noticesFile, "utf8"));
    const locked = JSON.parse(readFileSync(lockFile, "utf8")).packages ?? {};
    const problems = [];
    for (const { name, version } of listed) {
        const actual = locked[`node_modules/${name}`]?.version;
        if (actual !== version)
            problems.push(`${name} is listed at ${version}, and the page is built with ${actual ?? "none"}`);
    }
    for (const name of required) {
        if (!listed.some((one) => one.name === name)) problems.push(`${name} is in the page and not listed`);
    }
    return problems;
}
