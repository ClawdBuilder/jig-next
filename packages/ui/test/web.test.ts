// The page the server serves: `web/dist` is the build of the committed sources (`build.json`, recomputed here without the
// Vite toolchain), the server finds it, and neither the sources nor the bundle ever hand HTML to the browser to parse.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultWebRoot } from "../src/http.ts";
import { hashOutputs, hashSources, readManifest } from "../web/scripts/manifest.ts";

const WEB = fileURLToPath(new URL("../web", import.meta.url));

const filesUnder = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? filesUnder(full) : [full];
    });

const bundle = (): string =>
    filesUnder(path.join(WEB, "dist", "assets"))
        .filter((file) => file.endsWith(".js"))
        .map((file) => readFileSync(file, "utf8"))
        .join("\n");

test("web/dist is the build of the committed sources", () => {
    const manifest = readManifest(WEB);
    assert.equal(
        hashSources(WEB),
        manifest.sources,
        "a source changed without a rebuild: npm --prefix packages/ui/web run build",
    );
    assert.deepEqual(hashOutputs(WEB), manifest.files, "dist/ is not what the build wrote");
});

test("the built page inlines no font, which its Content-Security-Policy would refuse", () => {
    const assets = path.join(WEB, "dist", "assets");
    const css = readdirSync(assets).filter((file) => file.endsWith(".css"));
    assert.ok(css.length > 0, "the build has a stylesheet");
    for (const file of css)
        assert.doesNotMatch(readFileSync(path.join(assets, file), "utf8"), /url\(\s*["']?data:/, file);
});

test("the server finds the built page beside its sources", () => {
    assert.equal(defaultWebRoot(), path.join(WEB, "dist"));
    const index = readFileSync(path.join(WEB, "dist", "index.html"), "utf8");
    assert.match(index, /<script src="\/theme-boot\.js"><\/script>/);
    // The policy allows no inline script: every script is a file of this origin.
    assert.doesNotMatch(index, /<script>(?!<\/script>)|<script(?![^>]*\bsrc=)[^>]*>[^<]/);
    assert.doesNotMatch(index, /https?:\/\//);
});

test("the bundled CLI finds the page in ui-web beside its chunks, and no page is none", (t) => {
    const dist = mkdtempSync(path.join(tmpdir(), "jig-ui-web-"));
    t.after(() => rmSync(dist, { recursive: true, force: true }));
    const chunk = pathToFileURL(path.join(dist, "chunk-ABC123.mjs")).href;
    assert.equal(defaultWebRoot(chunk), undefined);
    mkdirSync(path.join(dist, "ui-web"));
    writeFileSync(path.join(dist, "ui-web", "index.html"), "<!doctype html>");
    assert.equal(defaultWebRoot(chunk), path.join(dist, "ui-web"));
});

test("no source of the page writes HTML", () => {
    const sources = [...filesUnder(path.join(WEB, "src")), ...filesUnder(path.join(WEB, "theme"))].filter((file) =>
        /\.(?:ts|tsx)$/.test(file),
    );
    assert.ok(sources.length > 5);
    for (const file of sources) {
        const text = readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
        for (const pattern of [
            /dangerouslySetInnerHTML/,
            /\binnerHTML\b/,
            /\bouterHTML\b/,
            /insertAdjacentHTML/,
            /document\.write/,
            /\beval\(/,
            /new Function\(/,
        ]) {
            assert.doesNotMatch(text, pattern, `${path.relative(WEB, file)}: ${pattern}`);
        }
    }
});

test("the bundle never sets raw HTML, and speaks of no particular agent", () => {
    const js = bundle();
    // React DOM names the prop in its own checks; what must never appear is the prop being given a value.
    assert.doesNotMatch(js, /dangerouslySetInnerHTML\s*:/);
    assert.doesNotMatch(js, /[{,]\s*__html\s*:/);
    for (const phrase of [/\bin Pi\b/, /Pi asks/, /@earendil-works/, /pi-coding-agent/])
        assert.doesNotMatch(js, phrase);
    assert.match(js, /jig-v2 ui/);
    // Only same-origin, relative requests.
    assert.doesNotMatch(js, /fetch\(\s*["'`]https?:/);
});
