// The page the server serves: `web/dist` is the build of the committed sources (`build.json`, recomputed here without the
// Vite toolchain), the server finds it, and it speaks of the agent session, never of another agent's prompt.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { webRoot } from "../src/http.ts";
import { hashOutputs, hashSources, readManifest } from "../web/scripts/manifest.ts";

const WEB = fileURLToPath(new URL("../web", import.meta.url));

test("web/dist is the build of the committed sources", () => {
    const manifest = readManifest(WEB);
    assert.equal(
        hashSources(WEB),
        manifest.sources,
        "a source changed without a rebuild: npm --prefix connectors/review/web run build",
    );
    assert.deepEqual(hashOutputs(WEB), manifest.files, "dist/ is not what the build wrote");
});

test("the server finds the built page beside its sources", () => {
    assert.equal(webRoot(), path.join(WEB, "dist"));
    const index = readFileSync(path.join(WEB, "dist", "index.html"), "utf8");
    assert.match(index, /data-theme-placeholder="true"/);
    assert.match(index, /__JIG_THEME_DEFAULT__/);
});

test("the page's words name the agent session, and no other agent", () => {
    const assets = path.join(WEB, "dist", "assets");
    const bundle = readdirSync(assets)
        .filter((name) => name.endsWith(".js"))
        .map((name) => readFileSync(path.join(assets, name), "utf8"))
        .join("\n");
    for (const phrase of [/in Pi\b/, /Pi asks/, /answer y\b/, /\by in Pi/, /Approve in Pi/, /\/code-review/]) {
        assert.doesNotMatch(bundle, phrase);
    }
    assert.match(bundle, /Approve without a passkey/);
    assert.match(bundle, /agent session/);
});
