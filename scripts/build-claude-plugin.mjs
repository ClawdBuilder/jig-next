// Bundles the Claude Code plugin's two programs into adapters/claude-code/dist: the hook and the gateway, and copies the
// review connector's built page to dist/review-web, where the bundled gateway serves it. A plugin is installed with no
// node_modules, so each bundle holds everything it needs. dist/ is never committed; `npm pack` of the
// adapter builds it (`prepack`).
//   node scripts/build-claude-plugin.mjs [--out <folder>]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "adapters/claude-code/dist");
// The review page, built and committed in the review connector: the bundled gateway serves it from `dist/review-web`.
const REVIEW_WEB = path.join(ROOT, "connectors/review/web/dist");

// A CommonJS dependency of the gateway asks for Node modules with `require`, which an ES module does not have.
const REQUIRE = [
    'import { createRequire as jigCreateRequire } from "node:module";',
    "const require = jigCreateRequire(import.meta.url);",
].join("\n");

const BUNDLES = [
    { name: "jig-hook.mjs", entry: "adapters/claude-code/src/hook-main.ts" },
    // The gateway with Jig's connectors built in: the adapter's own entry, so the gateway package names no connector.
    { name: "jig-gateway.mjs", entry: "adapters/claude-code/src/gateway-main.ts", banner: REQUIRE },
];

/** The gateway reads its version from the package.json beside its sources, and a bundle has none: it is written in. */
const gatewayVersion = {
    name: "gateway-version",
    setup(bundler) {
        bundler.onLoad({ filter: /[\\/]packages[\\/]gateway[\\/]src[\\/]gateway\.ts$/ }, (args) => {
            const read = 'readFileSync(new URL("../package.json", import.meta.url), "utf8")';
            const source = readFileSync(args.path, "utf8");
            if (!source.includes(read)) {
                throw new Error(
                    `${args.path} no longer reads its version as the build expects: update the build script`,
                );
            }
            const manifest = readFileSync(path.join(path.dirname(args.path), "../package.json"), "utf8");
            const inline = JSON.stringify(JSON.stringify({ version: JSON.parse(manifest).version }));
            return { contents: source.replace(read, () => inline), loader: "ts" };
        });
    },
};

/** The bytes of every file under a folder. */
function folderBytes(dir) {
    let total = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        total += entry.isDirectory() ? folderBytes(full) : statSync(full).size;
    }
    return total;
}

/** Builds both programs into `outDir`, copies the review page beside them, and gives each one's size. */
export async function buildClaudePlugin({ outDir = OUT } = {}) {
    const target = path.resolve(outDir);
    mkdirSync(target, { recursive: true });
    const built = [];
    for (const { name, entry, banner } of BUNDLES) {
        const file = path.join(target, name);
        await build({
            absWorkingDir: ROOT,
            entryPoints: [entry],
            outfile: file,
            platform: "node",
            target: "node22",
            format: "esm",
            bundle: true,
            packages: "bundle",
            plugins: [gatewayVersion],
            logLevel: "warning",
            ...(banner === undefined ? {} : { banner: { js: banner } }),
        });
        built.push({ name, file, bytes: statSync(file).size });
    }
    if (!existsSync(path.join(REVIEW_WEB, "index.html"))) {
        throw new Error(`${path.relative(ROOT, REVIEW_WEB)} has no index.html: build the review page first`);
    }
    const web = path.join(target, "review-web");
    rmSync(web, { recursive: true, force: true });
    cpSync(REVIEW_WEB, web, { recursive: true });
    built.push({ name: "review-web/", file: web, bytes: folderBytes(web) });
    return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    const built = await buildClaudePlugin(values.out === undefined ? {} : { outDir: values.out });
    for (const { name, file, bytes } of built) {
        console.log(`${name.padEnd(16)} ${(bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, file)}`);
    }
}
