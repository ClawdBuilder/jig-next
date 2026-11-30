// `skills sync`: sources and overlays from `jig.json`, the files it extends and the flags, into a Claude Code skills
// folder of the test's own.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { machine, read } from "./support.ts";
import type { Machine } from "./support.ts";

const skill = (name: string, body: string) => `---\nname: ${name}\n---\n\n${body}\n`;

/** A company file in a folder of its own, and your `jig.json`, both with skills. */
function configured(): Machine {
    const m = machine();
    // Relative paths are relative to the folder of `jig.json`, also in a file that lies elsewhere.
    m.put(path.join(m.configDir, "skills/review/SKILL.md"), skill("review", "Company review."));
    m.put(path.join(m.configDir, "skills/review/extra.md"), "More.");
    m.put(path.join(m.configDir, "skills/deploy.md"), skill("deploy", "Company deploy."));
    m.put(path.join(m.home, "overlays/orders.md"), skill("x", "Use the staging orders service."));
    m.put(path.join(m.root, "company/jig.json"), {
        skills: {
            sources: [
                { name: "review", path: "skills/review" },
                { name: "deploy", path: "skills/deploy.md" },
            ],
            overlays: [{ skill: "review", displayName: "Orders", path: "~/overlays/orders.md" }],
        },
    });
    m.put(path.join(m.home, "mine/deploy.md"), skill("deploy", "My deploy."));
    m.settings({
        extends: path.join(m.root, "company/jig.json"),
        skills: { sources: [{ name: "deploy", path: "~/mine/deploy.md" }] },
    });
    return m;
}

const synced = (m: Machine, name: string) => path.join(m.claudeDir, "skills", name, "SKILL.md");

describe("skills sync", () => {
    test("adds up the extended files', your own and the flags' lists, a later name winning", async () => {
        const m = configured();
        m.put(path.join(m.cwd, "local/notes.md"), skill("notes", "Notes."));
        m.put(path.join(m.cwd, "local/rule.md"), "Write them down.");
        const result = await m.run([
            "skills",
            "sync",
            "--source",
            "notes=local/notes.md",
            "--overlay=notes:Team Notes=local/rule.md",
            "--json",
        ]);
        assert.equal(result.code, 0, result.stderr);
        const report = result.json();
        assert.deepEqual([report.schema, report.ok, report.agents], [1, true, [{ agent: "claude-code", ok: true }]]);
        assert.deepEqual(report.sources, [
            { name: "review", path: path.join(m.configDir, "skills/review") },
            { name: "deploy", path: path.join(m.home, "mine/deploy.md") },
            { name: "notes", path: path.join(m.cwd, "local/notes.md") },
        ]);
        assert.equal(report.overlays.length, 2);
        assert.match(
            read(synced(m, "review")),
            /Company review\.\n\n## Orders rules\n\nUse the staging orders service\./,
        );
        assert.ok(existsSync(path.join(m.claudeDir, "skills/review/extra.md")));
        assert.match(read(synced(m, "deploy")), /My deploy\./);
        assert.match(read(synced(m, "notes")), /## Team Notes rules\n\nWrite them down\./);
    });

    test("tells a person what was synced, and warns of an overlay with no skill", async () => {
        const m = configured();
        const rule = m.put(path.join(m.cwd, "rule.md"), "x");
        const result = await m.run(["skills", "sync", "--agent", "claude-code", "--overlay", `nothing:N=${rule}`]);
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /Synced 2 skills with 1 overlay into claude-code:/);
        assert.match(result.stdout, /overlay {2}review \(Orders\)/);
        assert.match(result.stderr, /an overlay is for the skill nothing, which has no source/);
    });

    test("with nothing to sync says so, whether or not an agent is there", async () => {
        const m = machine();
        const result = await m.run(["skills", "sync"], { adapters: m.adapters(null) });
        assert.equal(result.code, 0);
        assert.match(result.stdout, /No skills to sync/);
    });

    test("syncs nothing while the settings have a problem", async () => {
        const m = configured();
        for (const settings of [
            "{ cut",
            { skills: { sources: [{ name: "a" }] } },
            { skills: { source: [] } },
            { skills: { overlays: "all" } },
        ]) {
            m.settings(settings);
            const result = await m.run(["skills", "sync", "--source", `a=${m.home}`]);
            assert.equal(result.code, 1, JSON.stringify(settings));
            assert.match(result.stderr, /nothing was synced/);
        }
        assert.ok(!existsSync(m.claudeDir));
    });

    test("fails without replacing a skill Jig did not write", async () => {
        const m = configured();
        m.put(synced(m, "review"), "the person's own");
        const result = await m.run(["skills", "sync"]);
        assert.equal(result.code, 1);
        assert.match(result.stderr, /were not synced into claude-code: .*Jig did not write/);
        assert.equal(read(synced(m, "review")), "the person's own");
    });

    test("refuses an unknown agent, no agent and a flag written wrong with exit 2", async () => {
        const m = configured();
        const none = { adapters: m.adapters(null) };
        const cases = [
            await m.run(["skills", "sync", "--agent", "other"]),
            await m.run(["skills", "sync"], none),
            await m.run(["skills", "sync", "--source", "no-equals"]),
            await m.run(["skills", "sync", "--source", "=path"]),
            await m.run(["skills", "sync", "--overlay", "skill=path"]),
        ];
        for (const result of cases) assert.equal(result.code, 2, result.stderr);
        assert.ok(!existsSync(m.claudeDir));
    });
});
