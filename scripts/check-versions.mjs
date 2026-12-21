// `npm run check`: Jig states one version everywhere it states its own. The root package.json is the source; these must
// equal it:
//   - the `version` of every workspace package (`packages/*`, `connectors/*`, `adapters/*`; the private `web/` pages
//     below them have their own and are not Jig's);
//   - every pin of a Jig package (`@clawdbuilder/jig` and `@clawdbuilder/jig-*`) in their dependencies, devDependencies, optionalDependencies and
//     peerDependencies;
//   - the version constants the sources report (each adapter's `ADAPTER_VERSION`, each built-in connector's);
//   - the Claude Code plugin's `plugin.json` and the version its `marketplace.json` lists;
//   - the same in package-lock.json, which `npm ci` installs from.
// And a workspace package that ships a `LICENSE` ships the root one, byte for byte. `scripts/set-version.mjs` changes them
// all at once.
//   node scripts/check-versions.mjs [--root <folder>]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WORKSPACE_GROUPS = ["packages", "connectors", "adapters"];
const PIN_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** A Jig package, whose pin must be Jig's version. */
export const JIG_PACKAGE = /^@clawdbuilder\/jig(?:-[a-z0-9-]+)?$/;

/** Installation examples pin the release so a tag change cannot silently select a different build. */
export const INSTALL_GUIDES = [
    "README.md",
    "docs/getting-started.md",
    "packages/cli/README.md",
    "adapters/claude-code/README.md",
    "adapters/pi/README.md",
];
export const installCommand = /^(npm install -g @clawdbuilder\/jig)(?:@(\S+))?$/gm;

/** The constants that state Jig's version in the sources: `const NAME = "x.y.z";`, once in each file. */
export const VERSION_CONSTANTS = [
    { file: "adapters/claude-code/src/setup.ts", name: "ADAPTER_VERSION" },
    { file: "adapters/codex/src/setup.ts", name: "ADAPTER_VERSION" },
    { file: "adapters/opencode/src/setup.ts", name: "ADAPTER_VERSION" },
    { file: "adapters/pi/src/setup.ts", name: "ADAPTER_VERSION" },
    { file: "connectors/api/src/connector.ts", name: "API_VERSION" },
    { file: "connectors/git-forge/src/connector.ts", name: "GIT_FORGE_VERSION" },
    { file: "connectors/jira/src/connector.ts", name: "JIRA_VERSION" },
    { file: "connectors/logs/src/connector.ts", name: "LOGS_VERSION" },
    { file: "connectors/mongo/src/connector.ts", name: "MONGO_VERSION" },
    { file: "connectors/ops/src/connector.ts", name: "OPS_VERSION" },
    { file: "connectors/review/src/connector.ts", name: "REVIEW_VERSION" },
    { file: "connectors/workflow/src/connector.ts", name: "WORKFLOW_VERSION" },
];

export const PLUGIN_MANIFEST = "adapters/claude-code/.claude-plugin/plugin.json";
export const MARKETPLACE_MANIFEST = "adapters/claude-code/.claude-plugin/marketplace.json";

/** The pattern of one constant: group 2 is its value. */
export const constantPattern = (name) => new RegExp(`(\\bconst ${name}(?:: string)? = ")([^"]*)(";)`, "g");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** The workspace folders that hold a package.json, relative to the root, in order. */
export function workspaceFolders(root) {
    return WORKSPACE_GROUPS.filter((group) => existsSync(path.join(root, group)))
        .flatMap((group) =>
            readdirSync(path.join(root, group), { withFileTypes: true })
                .filter(
                    (entry) => entry.isDirectory() && existsSync(path.join(root, group, entry.name, "package.json")),
                )
                .map((entry) => `${group}/${entry.name}`),
        )
        .sort();
}

/** The pins of Jig's own packages in a manifest or a lockfile entry, as `[where, version]`. */
function pinsOf(manifest, where) {
    return PIN_SECTIONS.flatMap((section) =>
        Object.entries(manifest[section] ?? {})
            .filter(([name]) => JIG_PACKAGE.test(name))
            .map(([name, version]) => [`${where} ${section}.${name}`, version]),
    );
}

/** Before npm ci, reject a registry copy of Jig anywhere in the dependency tree, including nested installs. */
export function workspaceLinkProblems(entries, workspaces) {
    const problems = [];
    for (const [name, folder] of workspaces) {
        const entry = entries[`node_modules/${name}`];
        if (entry?.link !== true || entry.resolved !== folder) {
            problems.push(`package-lock.json must link ${name} to ${folder}`);
        }
    }
    for (const [key, entry] of Object.entries(entries)) {
        if (!key.includes("node_modules/")) continue;
        const name = key.split("node_modules/").at(-1);
        if (!JIG_PACKAGE.test(name) && !JIG_PACKAGE.test(entry.name)) continue;
        if (key !== `node_modules/${name}` || !workspaces.has(name)) {
            problems.push(`package-lock.json must not install ${key} outside the workspace`);
        }
    }
    return problems;
}

/** Every place that states Jig's version, as `[where, version]`, and the problems in finding them. */
export function statedVersions(root, options = {}) {
    const constants = options.constants ?? VERSION_CONSTANTS;
    const stated = [];
    const problems = [];
    const folders = workspaceFolders(root);
    const workspaces = new Map();
    for (const folder of folders) {
        const manifest = readJson(path.join(root, folder, "package.json"));
        workspaces.set(manifest.name, folder);
        stated.push([`${folder}/package.json version`, manifest.version]);
        stated.push(...pinsOf(manifest, `${folder}/package.json`));
    }
    for (const { file, name } of constants) {
        const full = path.join(root, file);
        const found = existsSync(full) ? [...readFileSync(full, "utf8").matchAll(constantPattern(name))] : [];
        if (found.length !== 1)
            problems.push(`${file}: ${found.length} declarations of ${name}, where there should be one`);
        else stated.push([`${file} ${name}`, found[0]?.[2]]);
    }
    if (existsSync(path.join(root, PLUGIN_MANIFEST))) {
        stated.push([`${PLUGIN_MANIFEST} version`, readJson(path.join(root, PLUGIN_MANIFEST)).version]);
    }
    if (existsSync(path.join(root, MARKETPLACE_MANIFEST))) {
        for (const plugin of readJson(path.join(root, MARKETPLACE_MANIFEST)).plugins ?? []) {
            stated.push([`${MARKETPLACE_MANIFEST} plugins.${plugin.name}.version`, plugin.version]);
        }
    }
    for (const guide of INSTALL_GUIDES) {
        const file = path.join(root, guide);
        if (!existsSync(file)) continue;
        for (const match of readFileSync(file, "utf8").matchAll(installCommand)) {
            stated.push([`${guide} install command`, match[2]]);
        }
    }
    const lockFile = path.join(root, "package-lock.json");
    if (existsSync(lockFile)) {
        const entries = readJson(lockFile).packages ?? {};
        problems.push(...workspaceLinkProblems(entries, workspaces));
        stated.push(["package-lock.json version", entries[""]?.version]);
        for (const folder of folders) {
            const entry = entries[folder];
            if (entry === undefined) {
                problems.push(`package-lock.json has no entry for ${folder}: run npm install`);
                continue;
            }
            stated.push([`package-lock.json ${folder} version`, entry.version]);
            stated.push(...pinsOf(entry, `package-lock.json ${folder}`));
        }
    }
    return { stated, problems };
}

/** The workspace folders whose package.json ships a LICENSE (`files` names it), so that one must be there. */
export function shipsLicense(root) {
    return workspaceFolders(root).filter((folder) => {
        const manifest = readJson(path.join(root, folder, "package.json"));
        return Array.isArray(manifest.files) && manifest.files.includes("LICENSE");
    });
}

/** The workspace packages whose LICENSE is not the root one. Those named in `required` must have one. */
export function licenseProblems(root, required = []) {
    const original = readFileSync(path.join(root, "LICENSE"));
    const problems = [];
    for (const folder of workspaceFolders(root)) {
        const file = path.join(root, folder, "LICENSE");
        if (!existsSync(file)) {
            if (required.includes(folder)) problems.push(`${folder}/LICENSE is missing: copy the root LICENSE there`);
        } else if (!readFileSync(file).equals(original)) {
            problems.push(`${folder}/LICENSE differs from the root LICENSE: copy the root one over it`);
        }
    }
    return problems;
}

export function check(root, options = {}) {
    const version = readJson(path.join(root, "package.json")).version;
    const { stated, problems } = statedVersions(root, options);
    for (const [where, value] of stated) {
        if (value !== version) problems.push(`${where} is ${JSON.stringify(value)}, not ${version}`);
    }
    problems.push(...licenseProblems(root, options.licenses ?? shipsLicense(root)));
    return { version, checked: stated.length, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const flag = process.argv.indexOf("--root");
    const root = path.resolve(
        flag > 0 ? (process.argv[flag + 1] ?? ".") : path.join(path.dirname(process.argv[1]), ".."),
    );
    const { version, checked, problems } = check(root);
    if (problems.length > 0) {
        console.error(`Jig's versions or local workspace links need attention:\n  ${problems.join("\n  ")}`);
        process.exit(1);
    }
    console.log(`one version, ${version}, in all ${checked} places that state it`);
}
