// Setup and removal on a home of its own: the roundtrip, what stays the person's, and one setup list for two agents.
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createClaudeCodeAdapter, readSetupManifest } from "@clawdbuilder/jig-claude-code";
import { PI_PACKAGE_SPEC as JIG, PiSettingsError, readPiSetupManifest } from "../src/index.ts";
import { machine, parsed, put, read, temporary } from "./support.ts";

describe("setup and removal", () => {
    test("a plan writes nothing", async () => {
        const { adapter, ctx, files, piDir } = machine();
        const changes = await adapter.planSetup(ctx);
        assert.deepEqual(
            changes.map((change) => [change.kind, change.target]),
            [
                ["write", files.jig],
                ["merge", files.settings],
                ["write", files.list],
            ],
        );
        for (const file of [files.jig, files.list, piDir]) assert.equal(existsSync(file), false, file);
    });

    test("applies, then has nothing more to plan, and removes every trace", async () => {
        const { adapter, ctx, files, setUp, remove } = machine();
        const changes = await setUp();
        assert.equal(read(files.jig), "{}\n");
        assert.equal(read(files.settings), `{\n  "packages": [\n    "${JIG}"\n  ]\n}\n`);
        const manifest = readPiSetupManifest(ctx.stateDir);
        assert.deepEqual([manifest?.agent, manifest?.appliedAt], ["pi", "2026-03-04T05:06:07.000Z"]);
        assert.deepEqual(await adapter.planSetup(ctx), []);
        // The same plan applied again does nothing.
        const listed = read(files.list);
        await adapter.applySetup(changes);
        assert.equal(read(files.list), listed);
        await remove();
        for (const file of [files.jig, files.settings, files.list]) assert.equal(existsSync(file), false, file);
        assert.equal(readPiSetupManifest(ctx.stateDir), undefined);
        // And a removal repeated finds nothing left and takes nothing.
        await adapter.removeSetup(manifest!);
    });

    test("keeps the person's settings, their file's mode and a link, and puts the text back", async () => {
        const { home, files, setUp, remove } = machine();
        const original = '{\n    "theme": "dark",\n    "packages": [\n        "npm:other-package"\n    ]\n}\n';
        const dotfile = put(path.join(home, "dotfiles", "pi.json"), original);
        chmodSync(dotfile, 0o640);
        mkdirSync(path.dirname(files.settings), { recursive: true });
        symlinkSync(dotfile, files.settings);
        await setUp();
        assert.equal(lstatSync(files.settings).isSymbolicLink(), true);
        assert.equal(statSync(dotfile).mode & 0o777, 0o640);
        assert.deepEqual(parsed(dotfile).packages, ["npm:other-package", JIG]);
        await remove();
        assert.equal(read(dotfile), original);
    });

    test("leaves a jig.json the person edited, and the packages they added later", async () => {
        const { files, setUp, remove } = machine();
        await setUp();
        put(files.jig, '{ "rules": [] }\n');
        put(files.settings, JSON.stringify({ packages: [JIG, "npm:later"], theme: "light" }, null, 2));
        await remove();
        assert.equal(read(files.jig), '{ "rules": [] }\n');
        assert.deepEqual(parsed(files.settings), { packages: ["npm:later"], theme: "light" });
    });

    test("leaves Jig's package once the person has changed how it is listed", async () => {
        const { files, setUp, remove } = machine();
        await setUp();
        const theirs = JSON.stringify({ packages: [{ source: JIG, skills: [] }] });
        put(files.settings, theirs);
        await remove();
        assert.equal(read(files.settings), theirs);
        assert.equal(existsSync(files.list), false);
    });

    test("adds nothing when Jig is listed already, and removal then leaves it", async () => {
        const { adapter, ctx, files, setUp, remove } = machine();
        const theirs = JSON.stringify({ packages: [{ source: JIG }] });
        put(files.settings, theirs);
        const changes = await setUp();
        assert.deepEqual(
            changes.map((change) => change.target),
            [files.jig, files.list],
        );
        await remove();
        assert.equal(read(files.settings), theirs);
        assert.deepEqual((await adapter.planSetup(ctx)).length, 2);
    });

    test("rejects existing npm sources during planning and again at apply without touching user settings", async () => {
        for (const entries of [
            ["npm:@clawdbuilder/jig"],
            [{ source: "npm:@clawdbuilder/jig-pi@0.1.0" }],
            [JIG, "npm:@clawdbuilder/jig-pi"],
        ]) {
            const { adapter, ctx, files } = machine();
            put(files.jig, "{}");
            const plan = await adapter.planSetup(ctx);
            const original = JSON.stringify({ packages: entries });
            put(files.settings, original);
            await assert.rejects(adapter.planSetup(ctx), /conflicting Jig entry/);
            await assert.rejects(adapter.applySetup(plan), /conflicting Jig entry/);
            assert.equal(read(files.settings), original);
            assert.equal(existsSync(files.list), false);
        }
    });

    test("merges with the file as it is when applying, not as it was when planning", async () => {
        const { adapter, ctx, files, remove } = machine();
        const changes = await adapter.planSetup(ctx);
        put(files.jig, '{ "maskFields": ["nickname"] }\n');
        put(files.settings, '{ "packages": ["npm:meanwhile"] }\n');
        await adapter.applySetup(changes);
        assert.equal(read(files.jig), '{ "maskFields": ["nickname"] }\n', "a file that appeared is the person's");
        assert.deepEqual(parsed(files.settings).packages, ["npm:meanwhile", JIG]);
        await remove();
        assert.equal(read(files.jig), '{ "maskFields": ["nickname"] }\n');
        assert.deepEqual(parsed(files.settings).packages, ["npm:meanwhile"]);
    });

    test("a setup done again keeps one record, which still knows that Jig made the file", async () => {
        const { ctx, files, setUp, remove } = machine();
        await setUp();
        put(files.settings, "{}");
        await setUp();
        const merges = readPiSetupManifest(ctx.stateDir)?.changes.filter((change) => change.kind === "merge");
        assert.equal(merges?.length, 1);
        await remove();
        assert.equal(existsSync(files.settings), false);
    });

    test("uses the package it is given", async () => {
        const packageSpec = temporary();
        put(path.join(packageSpec, "package.json"), JSON.stringify({ name: "@clawdbuilder/jig-pi" }));
        const { files, setUp, remove } = machine({ packageSpec });
        await setUp();
        assert.deepEqual(parsed(files.settings).packages, [packageSpec]);
        await remove();
        assert.equal(existsSync(files.settings), false);
    });

    test("stops before writing anything on unreadable settings or an unreadable list", async () => {
        const broken = machine();
        put(broken.files.settings, "{ nope");
        await assert.rejects(broken.adapter.planSetup(broken.ctx), (error: Error) => {
            assert.ok(error instanceof PiSettingsError);
            return error.message.startsWith(`${broken.files.settings}: `);
        });
        const listed = machine();
        const changes = await listed.adapter.planSetup(listed.ctx);
        for (const text of ["not a list", "null", '{ "version": 1, "agents": null }']) {
            put(listed.files.list, text);
            await assert.rejects(listed.adapter.applySetup(changes), /is not a setup list Jig can read/, text);
            assert.equal(read(listed.files.list), text);
        }
        assert.ok(!existsSync(listed.files.jig) && !existsSync(listed.files.settings));
    });

    test("refuses a change or a manifest that is not its own", async () => {
        const { adapter } = machine();
        const odd = { kind: "write", target: "/nowhere", summary: "" } as const;
        await assert.rejects(adapter.applySetup([odd]), /not a change Jig planned/);
        const manifest = { agent: "claude-code", version: "1.0.0", appliedAt: "", changes: [] };
        await assert.rejects(adapter.removeSetup(manifest), /not pi/);
    });
});

describe("one setup list for two agents", () => {
    function both() {
        const pi = machine();
        const claude = createClaudeCodeAdapter({ runProgram: async () => "2.1.300\n" });
        const claudeSettings = path.join(pi.home, ".claude", "settings.json");
        const setUpClaude = async () => claude.applySetup(await claude.planSetup(pi.ctx));
        const removeClaude = async () => claude.removeSetup(readSetupManifest(pi.ctx.stateDir)!);
        const listed = () => Object.keys(parsed(pi.files.list).agents).sort();
        return { ...pi, claudeSettings, setUpClaude, removeClaude, listed };
    }

    for (const first of ["pi", "claude-code"] as const) {
        test(`keeps both entries and removes each alone, with ${first} first`, async () => {
            const m = both();
            const steps = [m.setUp, m.setUpClaude];
            for (const step of first === "pi" ? steps : steps.toReversed()) await step();
            assert.deepEqual(m.listed(), ["claude-code", "pi"]);
            const claudeEntry = readSetupManifest(m.ctx.stateDir);
            const claudeText = read(m.claudeSettings);
            await m.remove();
            assert.deepEqual(m.listed(), ["claude-code"]);
            assert.deepEqual(readSetupManifest(m.ctx.stateDir), claudeEntry);
            assert.equal(read(m.claudeSettings), claudeText);
            assert.equal(existsSync(m.files.settings), false);
            await m.setUp();
            const piEntry = readPiSetupManifest(m.ctx.stateDir);
            await m.removeClaude();
            assert.deepEqual(m.listed(), ["pi"]);
            assert.deepEqual(readPiSetupManifest(m.ctx.stateDir), piEntry);
            assert.deepEqual(parsed(m.files.settings).packages, [JIG]);
            await m.remove();
            assert.equal(existsSync(m.files.list), false);
            rmSync(m.claudeSettings, { force: true });
        });
    }
});

test("a bundled Pi setup uses the local package and refuses a conflicting legacy entry", async () => {
    const packageSpec = temporary();
    put(path.join(packageSpec, "package.json"), JSON.stringify({ name: "@clawdbuilder/jig-pi" }));
    const { adapter, ctx, files, setUp, remove } = machine({ packageSpec });
    const original = JSON.stringify({ packages: ["npm:@clawdbuilder/jig@*"] });
    put(files.settings, original);
    await assert.rejects(adapter.planSetup(ctx), /conflicting Jig entry/);
    assert.equal(read(files.settings), original);
    put(files.settings, "{}");
    await setUp();
    assert.deepEqual(parsed(files.settings).packages, [packageSpec]);
    assert.deepEqual(await adapter.planSetup(ctx), []);
    await remove();
    assert.deepEqual(parsed(files.settings), {});
    const transient = machine({ packageSpec: path.join(packageSpec, "_npx", "tmp") });
    await assert.rejects(transient.adapter.planSetup(transient.ctx), /permanent installation/);
});
