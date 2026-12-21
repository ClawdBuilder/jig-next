// Sets Jig's version everywhere `scripts/check-versions.mjs` looks: the root package.json, every workspace package and
// its pins of Jig's packages, the adapters' and connectors' version constants, the Claude Code plugin's two manifests, and
// package-lock.json, which `npm install --package-lock-only --ignore-scripts` writes again from the manifests. Only the
// version strings change: each file keeps its layout. Ends with the same check `npm run check` makes.
//   node scripts/set-version.mjs <version> [--no-lock]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXACT } from "./check-pinned-deps.mjs";
import {
    check,
    constantPattern,
    INSTALL_GUIDES,
    installCommand,
    JIG_PACKAGE,
    MARKETPLACE_MANIFEST,
    PLUGIN_MANIFEST,
    VERSION_CONSTANTS,
    workspaceFolders,
} from "./check-versions.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The first `"version": "..."` of a JSON text, set to `version`. In every manifest here that is the package's own. */
const withVersion = (text, version) =>
    text.replace(/("version"\s*:\s*")[^"]*(")/, (_, open, close) => open + version + close);

/** Every pin of a Jig package in a manifest's text, set to `version`. A pin is a key such as "@clawdbuilder/jig-policy". */
const withPins = (text, version) =>
    text.replace(/("(@clawdbuilder\/jig(?:-[a-z0-9-]+)?)"\s*:\s*")[^"]*(")/g, (whole, open, name, close) =>
        JIG_PACKAGE.test(name) ? open + version + close : whole,
    );

function rewrite(file, change) {
    // A workspace without one of the files (a test's) has nothing to change there; the check after says what is missing.
    if (!existsSync(file)) return false;
    const before = readFileSync(file, "utf8");
    const after = change(before);
    if (after !== before) writeFileSync(file, after);
    return after !== before;
}

/** Writes `version` into every file that states it, and gives the files it changed, relative to `root`. */
export function setVersion(root, version) {
    if (!EXACT.test(version)) throw new Error(`${version} is not an exact version such as 1.2.3 or 0.2.0-beta.1`);
    const changed = [];
    const touch = (relative, change) => {
        if (rewrite(path.join(root, relative), change)) changed.push(relative);
    };
    touch("package.json", (text) => withVersion(text, version));
    for (const folder of workspaceFolders(root)) {
        touch(`${folder}/package.json`, (text) => withPins(withVersion(text, version), version));
    }
    for (const { file, name } of VERSION_CONSTANTS) {
        touch(file, (text) => text.replace(constantPattern(name), (_, open, _old, close) => open + version + close));
    }
    for (const guide of INSTALL_GUIDES) {
        touch(guide, (text) => text.replace(installCommand, (_, command) => `${command}@${version}`));
    }
    touch(PLUGIN_MANIFEST, (text) => withVersion(text, version));
    touch(MARKETPLACE_MANIFEST, (text) => withVersion(text, version));
    return changed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [version] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
    if (version === undefined) {
        console.error("usage: node scripts/set-version.mjs <version> [--no-lock]");
        process.exit(2);
    }
    const changed = setVersion(ROOT, version);
    if (!process.argv.includes("--no-lock")) {
        const npm = spawnSync(
            "npm",
            ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
            {
                cwd: ROOT,
                stdio: "inherit",
            },
        );
        if (npm.status !== 0) process.exit(npm.status ?? 1);
    }
    const { problems } = check(ROOT);
    console.log(
        `${version}: ${changed.length} files changed${changed.length > 0 ? `:\n  ${changed.join("\n  ")}` : ""}`,
    );
    if (problems.length > 0) {
        console.error(`still not the same everywhere:\n  ${problems.join("\n  ")}`);
        process.exit(1);
    }
}
