// What every bundle build shares: the folder it starts from, keeping package resolution inside this repository, the
// version written in where a module would read its package.json, and the checks that a bundle stands alone.
import { builtinModules } from "node:module";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// A CommonJS dependency asks for Node modules with `require`, which an ES module does not have.
export const REQUIRE_BANNER = [
    'import { createRequire as jigCreateRequire } from "node:module";',
    "const require = jigCreateRequire(import.meta.url);",
].join("\n");

const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

/** Whether a specifier names a Node built-in: `fs`, `node:fs`, `fs/promises`, `node:test`. */
export const isBuiltin = (specifier) => BUILTINS.has(specifier) || specifier.startsWith("node:");

/** Empties a folder a build owns, so nothing from an earlier build (an old chunk, a renamed bundle) is packed with it. */
export function cleanOut(dir) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
}

const inside = (file, dir) => {
    const relative = path.relative(dir, file);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/**
 * Node looks for a package in every `node_modules` above the importer, so a folder above the checkout can supply one that
 * package-lock.json never installed, and the bundle would then hold code that CI's would not. This plugin resolves a bare
 * specifier as esbuild would, and leaves it unresolved, as on a clean checkout, when it lands outside the repository.
 * `assertSelfContained` then fails the build for it, unless it is an optional `require` that its importer guards.
 */
export const confineToRepo = {
    name: "confine-to-repo",
    setup(bundler) {
        bundler.onResolve({ filter: /^[^./]/ }, async (args) => {
            if (args.pluginData?.confined === true || isBuiltin(args.path)) return undefined;
            const found = await bundler.resolve(args.path, {
                kind: args.kind,
                importer: args.importer,
                namespace: args.namespace,
                resolveDir: args.resolveDir,
                pluginData: { confined: true },
            });
            if (found.errors.length > 0 || found.external || found.namespace !== "file") return undefined;
            if (inside(found.path, ROOT)) return undefined;
            return { path: args.path, external: true };
        });
    },
};

/** How a module of this repository reads its own version. */
export const PACKAGE_JSON_READ = 'readFileSync(new URL("../package.json", import.meta.url), "utf8")';

/**
 * A module of this repository that reads its version from the package.json beside its sources gets it written in: a
 * bundle has no such file beside it, and finding one there would be luck. `assertNoRuntimePackageJsonRead` fails a build
 * in which a read is left, such as one written another way.
 */
export const inlinePackageVersion = {
    name: "inline-package-version",
    setup(bundler) {
        bundler.onLoad({ filter: /\.[cm]?ts$/ }, (args) => {
            if (!inside(args.path, ROOT) || args.path.split(path.sep).includes("node_modules")) return undefined;
            const source = readFileSync(args.path, "utf8");
            if (!source.includes(PACKAGE_JSON_READ)) return undefined;
            const manifest = JSON.parse(readFileSync(path.join(path.dirname(args.path), "../package.json"), "utf8"));
            const inline = JSON.stringify(JSON.stringify({ version: manifest.version }));
            return { contents: source.replaceAll(PACKAGE_JSON_READ, () => inline), loader: "ts" };
        });
    },
};

/** The folder of the npm package a file belongs to (after its last `node_modules`), or undefined for a file of this repository. */
export function packageDirOf(file) {
    const parts = file.split(path.sep);
    const at = parts.lastIndexOf("node_modules");
    if (at < 0 || at + 1 >= parts.length) return undefined;
    const length = parts[at + 1]?.startsWith("@") ? 2 : 1;
    return parts.slice(0, at + 1 + length).join(path.sep);
}

/** The folders of the npm packages whose files went into a bundle. An input of a plugin's own namespace is not a file. */
export function packageDirsOf(metafile, root = ROOT) {
    const dirs = new Set();
    for (const input of Object.keys(metafile.inputs)) {
        if (/^[a-z-]+:/i.test(input)) continue;
        const dir = packageDirOf(path.resolve(root, input));
        if (dir !== undefined) dirs.add(dir);
    }
    return [...dirs];
}

/** The optional peer dependencies of the packages in a bundle: what they `require` only when it is there. */
export function optionalPeersOf(metafile, root = ROOT) {
    return packageDirsOf(metafile, root).flatMap((dir) => {
        const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
        return Object.entries(manifest.peerDependenciesMeta ?? {})
            .filter(([, meta]) => meta?.optional === true)
            .map(([name]) => name);
    });
}

/**
 * Fails unless every import a bundle leaves for run time is a Node built-in. The one exception is an optional peer
 * dependency of a bundled package (the MongoDB driver's Kerberos, AWS, GCP, encryption and compression add-ons, which Jig
 * does not use): its importer `require`s it inside a `try`, so it may stay unresolved as a `require` call, never as an
 * `import`, which would fail when the bundle loads.
 */
export function assertSelfContained(metafile, { label = "the bundle", optional = optionalPeersOf(metafile) } = {}) {
    const allowed = new Set(optional);
    const problems = [];
    for (const [output, { imports }] of Object.entries(metafile.outputs)) {
        for (const { path: specifier, kind, external } of imports) {
            if (!external || isBuiltin(specifier)) continue;
            const name = specifier.startsWith("@")
                ? specifier.split("/").slice(0, 2).join("/")
                : specifier.split("/")[0];
            if (kind === "require-call" && allowed.has(name)) continue;
            problems.push(`${output}: ${kind} of "${specifier}"`);
        }
    }
    if (problems.length > 0) {
        throw new Error(
            `${label} needs packages it does not hold, which an install of it will not have:\n  ${problems.join("\n  ")}`,
        );
    }
}

/** Fails when a built file still reads a package.json beside it at run time. `files` are the bundle's JavaScript files. */
export function assertNoRuntimePackageJsonRead(files) {
    const reading = files.filter((file) => /["'`]\.\.?\/package\.json["'`]/.test(readFileSync(file, "utf8")));
    if (reading.length > 0) {
        throw new Error(
            `${reading.join(", ")} still read a package.json at run time: write the version in (scripts/bundle.mjs, inlinePackageVersion)`,
        );
    }
}

/** The JavaScript files a build wrote, from its metafile, as absolute paths. */
export const outputFiles = (metafile) =>
    Object.keys(metafile.outputs)
        .filter((file) => /\.(?:m?js|cjs)$/.test(file))
        .map((file) => path.resolve(ROOT, file));
