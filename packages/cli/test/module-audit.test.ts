// A new process running Codex's adapter commands loads no gateway, runtime, MCP, connector, plugin or network module.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import { HEAVY_MODULES, loadedBy } from "./module-audit.ts";
import { machine } from "./support.ts";

describe("the Codex adapter's light startup", () => {
    test("setup, doctor and skills sync load its own files and nothing heavy", () => {
        const m = machine();
        const loaded = loadedBy(
            [["help", "run"], ["setup", "codex", "--yes"], ["doctor"], ["skills", "sync", "--agent", "codex"]],
            m.env,
            m.cwd,
        );
        for (const part of ["setup", "doctor", "skills"]) {
            assert.ok(
                loaded.some((url) => url.endsWith(`/adapters/codex/src/${part}.ts`)),
                `codex ${part}`,
            );
        }
        assert.deepEqual(
            loaded.filter((url) => HEAVY_MODULES.test(url)),
            [],
        );
        assert.ok(m.tree().includes(path.join(m.codexDir, "config.toml")));
    });
});
