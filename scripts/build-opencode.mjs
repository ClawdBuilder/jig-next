// Bundles Jig for OpenCode into adapters/opencode/dist: the plugin OpenCode loads (`jig-plugin.js`: a `.js` file, since
// OpenCode does not load `.mjs` plugins), the MCP gateway it starts (`jig-gateway.mjs`), the program `jig-sh` runs to put
// a shell in the OS sandbox (`jig-sandbox-shim.mjs`), and the filtered-network proxy the plugin starts as its own process
// (`jig-sandbox-proxy.mjs`). It copies the review connector's built page to dist/review-web, where the gateway's
// `review` serves it. The plugin holds the policy engine and the pure part of jig-sandbox, and the build fails if
// anything heavier gets in. Each bundle holds everything it needs, so none reads a node_modules, and the build fails if
// one needs a package it does not hold. dist/THIRD-PARTY-NOTICES.txt lists every package in them, with its license.
// dist/ is never committed; `npm pack` of the adapter builds it (`prepack`). The CLI's build puts the same files beside
// its own bundle, since `jig setup opencode` points OpenCode at them there.
//   node scripts/build-opencode.mjs [--out <folder>]
import { cpSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import {
    assertNoRuntimePackageJsonRead,
    assertSelfContained,
    cleanOut,
    confineToRepo,
    inlinePackageVersion,
    outputFiles,
    REQUIRE_BANNER,
    ROOT,
} from "./bundle.mjs";
import { collectNotices } from "./notices.mjs";

const OUT = path.join(ROOT, "adapters/opencode/dist");
export const PLUGIN_BUNDLE = "jig-plugin.js";
export const GATEWAY_BUNDLE = "jig-gateway.mjs";
export const SHIM_BUNDLE = "jig-sandbox-shim.mjs";
export const PROXY_BUNDLE = "jig-sandbox-proxy.mjs";
export const NOTICES = "THIRD-PARTY-NOTICES.txt";
// The review page, built and committed in the review connector.
const REVIEW_WEB = path.join(ROOT, "connectors/review/web/dist");

/** Source folders whose code must never be in the plugin: the managed sandbox, its proxy, the runtime, the gateway and
 *  the connectors. The plugin may take from jig-sandbox only what `@clawdbuilder/jig-sandbox/pure` exports. */
const NOT_IN_PLUGIN = [
    /^packages\/sandbox\/src\/(proxy|proxy-main|linux|macos|provider|shim-main)\.ts$/,
    /^packages\/runtime\//,
    /^packages\/gateway\//,
    /^connectors\//,
    /^node_modules\//,
];

const BUNDLES = [
    { name: PLUGIN_BUNDLE, entry: "adapters/opencode/src/plugin-main.ts" },
    // The gateway with Jig's connectors built in: the adapter's own entry, so the gateway package names no connector.
    { name: GATEWAY_BUNDLE, entry: "adapters/opencode/src/gateway-main.ts", banner: REQUIRE_BANNER },
    { name: SHIM_BUNDLE, entry: "packages/sandbox/src/shim-main.ts" },
    { name: PROXY_BUNDLE, entry: "packages/sandbox/src/proxy-main.ts" },
];

const folderBytes = (folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .reduce((sum, entry) => sum + statSync(path.join(entry.parentPath, entry.name)).size, 0);

/** Fails when a source the plugin must not hold went into it. */
function checkPluginInputs(metafile) {
    const inputs = Object.keys(metafile.inputs).map((input) => input.replaceAll("\\", "/"));
    const held = inputs.filter((input) => NOT_IN_PLUGIN.some((pattern) => pattern.test(input)));
    if (held.length > 0) throw new Error(`${PLUGIN_BUNDLE} holds what it must not: ${held.join(", ")}`);
}

/** Builds the four programs into `outDir`, emptied first unless `clean` is false, copies the review page beside them,
 *  writes the notices, and gives their sizes (and a bundle's metafile). */
export async function buildOpenCode({ outDir = OUT, clean = true } = {}) {
    const target = path.resolve(outDir);
    if (clean) cleanOut(target);
    const built = [];
    for (const { name, entry, banner } of BUNDLES) {
        const file = path.join(target, name);
        const { metafile } = await build({
            absWorkingDir: ROOT,
            entryPoints: [entry],
            outfile: file,
            platform: "node",
            target: "node22",
            format: "esm",
            bundle: true,
            packages: "bundle",
            plugins: [inlinePackageVersion, confineToRepo],
            logLevel: "warning",
            metafile: true,
            ...(banner === undefined ? {} : { banner: { js: banner } }),
        });
        if (name === PLUGIN_BUNDLE) checkPluginInputs(metafile);
        assertSelfContained(metafile, { label: name });
        assertNoRuntimePackageJsonRead(outputFiles(metafile));
        built.push({ name, file, bytes: statSync(file).size, metafile });
    }
    if (!existsSync(path.join(REVIEW_WEB, "index.html"))) {
        throw new Error(`${path.relative(ROOT, REVIEW_WEB)} has no index.html: build the review page first`);
    }
    const web = path.join(target, "review-web");
    cpSync(REVIEW_WEB, web, { recursive: true });
    const notices = path.join(target, NOTICES);
    writeFileSync(
        notices,
        collectNotices({
            title: "Jig for OpenCode (@clawdbuilder/jig-opencode)",
            metafiles: built.map((one) => one.metafile),
            extra: [{ title: "the review page (review-web)", file: path.join(REVIEW_WEB, NOTICES) }],
        }),
    );
    built.push({ name: "review-web/", file: web, bytes: folderBytes(web) });
    built.push({ name: NOTICES, file: notices, bytes: statSync(notices).size });
    return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    const built = await buildOpenCode(values.out === undefined ? {} : { outDir: values.out });
    for (const { name, file, bytes } of built) {
        console.log(`${name.padEnd(22)} ${(bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, file)}`);
    }
}
