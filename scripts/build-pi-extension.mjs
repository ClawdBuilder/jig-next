// Bundles Jig for Pi's extension into adapters/pi/dist/jig-pi.mjs, the file the package's `pi.extensions` names, and
// copies the review connector's built page to dist/review-web, where the bundled `review` serves it. Pi installs a
// package with its npm dependencies, but the bundle needs none: it holds the runtime, the policy engine, the built-in
// connectors, jig-sandbox and its proxy, and the parts of the gateway the extension uses, and no Pi. dist/ is never
// committed; `npm pack` of the adapter builds it (`prepack`).
//
// The extension takes four plain modules of the gateway: its tool list, the `jig` status tool, the browser opener and
// its version. The gateway's index also starts MCP servers, and esbuild cannot leave out a module that does something
// when it loads, so the index would bring both MCP SDKs along unused. The build reads those four modules directly
// instead. A name the extension imports that they do not export fails the build.
//   node scripts/build-pi-extension.mjs [--out <folder>]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "adapters/pi/dist");
const ENTRY = "adapters/pi/src/extension-main.ts";
export const BUNDLE_NAME = "jig-pi.mjs";
const GATEWAY_SRC = path.join(ROOT, "packages/gateway/src");
// The review page, built and committed in the review connector: the bundled `review` serves it from `dist/review-web`.
const REVIEW_WEB = path.join(ROOT, "connectors/review/web/dist");

function folderBytes(folder) {
    let total = 0;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const file = path.join(folder, entry.name);
        total += entry.isDirectory() ? folderBytes(file) : statSync(file).size;
    }
    return total;
}

/** `@clawdbuilder/jig-gateway` as the extension uses it, without the MCP server. */
const gatewayParts = {
    name: "gateway-parts",
    setup(bundler) {
        bundler.onResolve({ filter: /^@clawdbuilder\/jig-gateway$/ }, () => ({
            path: "gateway",
            namespace: "jig-gateway-parts",
        }));
        bundler.onLoad({ filter: /.*/, namespace: "jig-gateway-parts" }, () => {
            const manifest = JSON.parse(readFileSync(path.join(GATEWAY_SRC, "../package.json"), "utf8"));
            const from = (file) => JSON.stringify(path.join(GATEWAY_SRC, file));
            const contents = [
                `export { jigTool, STATUS_OUTCOMES, statusText } from ${from("jig-tool.ts")};`,
                `export { DIR_DESCRIPTION, describeTool, mcpInputSchema } from ${from("tool-list.ts")};`,
                `export { browserCommand, openBrowserUrl } from ${from("browser.ts")};`,
                `export const GATEWAY_VERSION = ${JSON.stringify(manifest.version)};`,
            ].join("\n");
            return { contents, loader: "ts", resolveDir: GATEWAY_SRC };
        });
    },
};

// A CommonJS dependency asks for Node modules with `require`, which an ES module does not have.
const REQUIRE = [
    'import { createRequire as jigCreateRequire } from "node:module";',
    "const require = jigCreateRequire(import.meta.url);",
].join("\n");

/** Builds the extension into `outDir`, copies the review page beside it, and gives their sizes. */
export async function buildPiExtension({ outDir = OUT } = {}) {
    const target = path.resolve(outDir);
    mkdirSync(target, { recursive: true });
    const file = path.join(target, BUNDLE_NAME);
    await build({
        absWorkingDir: ROOT,
        entryPoints: [ENTRY],
        outfile: file,
        platform: "node",
        target: "node22",
        format: "esm",
        bundle: true,
        packages: "bundle",
        plugins: [gatewayParts],
        banner: { js: REQUIRE },
        logLevel: "warning",
    });
    if (!existsSync(path.join(REVIEW_WEB, "index.html"))) {
        throw new Error(`${path.relative(ROOT, REVIEW_WEB)} has no index.html: build the review page first`);
    }
    const web = path.join(target, "review-web");
    rmSync(web, { recursive: true, force: true });
    cpSync(REVIEW_WEB, web, { recursive: true });
    return { name: BUNDLE_NAME, file, bytes: statSync(file).size, web: { file: web, bytes: folderBytes(web) } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    const { name, file, bytes, web } = await buildPiExtension(values.out === undefined ? {} : { outDir: values.out });
    console.log(`${name.padEnd(16)} ${(bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, file)}`);
    console.log(
        `${"review-web/".padEnd(16)} ${(web.bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, web.file)}`,
    );
}
