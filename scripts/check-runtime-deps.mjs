// `npm run check`: shipped code imports only what a user's install has.
//
// The code that runs inside Pi (`plugins/` and `examples/`): `pi install git:` installs the root
// package.json's `dependencies` and nothing else (Pi's docs/packages.md), so a bare import in a plugin must name
//   - a `dependencies` entry of the root package.json,
//   - a Node built-in, or
//   - one of Pi's host packages, which package.json lists in `peerDependencies` and Pi supplies at run time.
// A `devDependencies` entry does not count: it is on the maintainer's machine and in CI, where a missing dependency stays hidden.
// Pi's docs also say not to list a host package in `dependencies`, which is checked here too.
//
// A workspace package (a folder of `packages/`, `connectors/`, `adapters/` or `harness/`) is installed by its own
// package.json, so a bare import in it must name its own `dependencies` or `peerDependencies`, a Node built-in, or the
// package itself. What only the root declares does not count: the package would not have it on its own.
//
// A package in BUNDLED ships bundles that hold its imports (its build fails if one is missing), so its sources import
// its devDependencies, and it has no `dependencies` at all: an install of it brings nothing else.
//   node scripts/check-runtime-deps.mjs [--root <folder>]
import { builtinModules } from "node:module";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importsOf } from "./imports.mjs";
import { PUBLISHED } from "./published.mjs";

// The folders whose every entry is runtime code. One that does not exist yet is skipped. Pi's are held to the root
// package.json; a workspace's entry is held to its own.
const PI_GROUPS = ["plugins", "examples"];
const WORKSPACE_GROUPS = ["packages", "connectors", "adapters", "harness"];
// The folders of a plugin that Pi does not run: tests, the review page (its own package, built to dist/), docs, build scripts.
const NOT_RUNTIME = new Set(["test", "web", "docs", "scripts", "dist", "skills", "themes"]);
const CODE = /\.(?:ts|mts|cts|js|mjs|cjs)$/;
/** The public CLI and the two private adapters whose bundles it embeds. */
export const BUNDLED = new Set([
    ...PUBLISHED.map((one) => one.name),
    "@clawdbuilder/jig-pi",
    "@clawdbuilder/jig-claude-code",
]);

/** Every runtime source file under a plugin or example folder, relative to the root. */
function runtimeFiles(root, folder, top = true) {
    return readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap((entry) => {
        const relative = path.join(folder, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "node_modules" || (top && NOT_RUNTIME.has(entry.name))) return [];
            return runtimeFiles(root, relative, false);
        }
        return CODE.test(entry.name) ? [relative] : [];
    });
}

/** The package a bare specifier names: `hono/body-limit` is `hono`, `@scope/pkg/sub` is `@scope/pkg`. */
function packageOf(specifier) {
    const parts = specifier.split("/");
    return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier);
}

/** The bare imports of a file, with their line numbers. Relative paths and `node:` modules are not listed. */
export function bareImports(text) {
    return importsOf(text).filter(
        ({ specifier }) => !specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("node:"),
    );
}

const readManifest = (file) => JSON.parse(readFileSync(file, "utf8"));
const namesOf = (section) => Object.keys(section ?? {});

/** The folders of a group, as paths relative to the root. */
function entriesOf(root, groups) {
    return groups
        .filter((group) => existsSync(path.join(root, group)))
        .flatMap((group) => readdirSync(path.join(root, group)).map((entry) => path.join(group, entry)));
}

/** What the files of a folder under plugins/ or examples/ may import, and why anything else is refused. */
function rootRule(manifest) {
    const devDependencies = new Set(namesOf(manifest.devDependencies));
    return {
        allowed: new Set([...namesOf(manifest.dependencies), ...namesOf(manifest.peerDependencies)]),
        why: (name) =>
            devDependencies.has(name)
                ? "a devDependency, which `pi install git:` does not install"
                : "not in the root package.json at all",
    };
}

/** The same for a workspace package, from its own package.json. */
function workspaceRule(root, folder) {
    const file = path.join(root, folder, "package.json");
    const where = `${folder.split(path.sep).join("/")}/package.json`;
    if (!existsSync(file)) return { allowed: new Set(), why: () => `and there is no ${where} to declare it` };
    const manifest = readManifest(file);
    const devDependencies = new Set(namesOf(manifest.devDependencies));
    const own = typeof manifest.name === "string" ? [manifest.name] : [];
    if (BUNDLED.has(manifest.name)) {
        return {
            allowed: new Set([...devDependencies, ...namesOf(manifest.peerDependencies), ...own]),
            why: () => `not in the devDependencies of ${where}, which its bundle is built from`,
            extra: namesOf(manifest.dependencies).map(
                (name) =>
                    `${where}: ${name} is a dependency, and ${manifest.name} ships as a bundle that installs nothing`,
            ),
        };
    }
    return {
        allowed: new Set([...namesOf(manifest.dependencies), ...namesOf(manifest.peerDependencies), ...own]),
        why: (name) =>
            devDependencies.has(name)
                ? `a devDependency of ${where}, which an install of the package does not bring`
                : `not in the dependencies or peerDependencies of ${where}`,
    };
}

export function check(root) {
    const manifest = readManifest(path.join(root, "package.json"));
    const hosts = new Set(namesOf(manifest.peerDependencies));
    const builtins = new Set(builtinModules.map((name) => name.replace(/^node:/, "")));
    const problems = [];

    for (const name of namesOf(manifest.dependencies)) {
        if (hosts.has(name)) {
            problems.push(`package.json: ${name} is a Pi host package, so it is a peerDependency, not a dependency`);
        }
    }

    let files = 0;
    let imports = 0;
    const pi = rootRule(manifest);
    const folders = [
        ...entriesOf(root, PI_GROUPS).map((folder) => ({ folder, rule: pi })),
        ...entriesOf(root, WORKSPACE_GROUPS).map((folder) => ({ folder, rule: workspaceRule(root, folder) })),
    ];
    for (const { folder, rule } of folders) {
        problems.push(...(rule.extra ?? []));
        for (const file of runtimeFiles(root, folder)) {
            files += 1;
            for (const { specifier, line } of bareImports(readFileSync(path.join(root, file), "utf8"))) {
                imports += 1;
                const name = packageOf(specifier);
                if (builtins.has(name) || rule.allowed.has(name)) continue;
                problems.push(`${file}:${line}: imports "${specifier}", ${rule.why(name)}`);
            }
        }
    }
    return { files, imports, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const flag = process.argv.indexOf("--root");
    const root = path.resolve(
        flag > 0 ? (process.argv[flag + 1] ?? ".") : path.join(path.dirname(process.argv[1]), ".."),
    );
    const { files, imports, problems } = check(root);
    if (problems.length > 0) {
        console.error(
            `Shipped code imports something a user's install does not have. Declare it in "dependencies" of the package.json named below (a plugin's is the root one), or stop importing it:\n  ${problems.join("\n  ")}`,
        );
        process.exit(1);
    }
    console.log(
        `runtime dependencies are declared: ${imports} bare imports in ${files} files, each a declared dependency, a Node module or a Pi host package`,
    );
}
