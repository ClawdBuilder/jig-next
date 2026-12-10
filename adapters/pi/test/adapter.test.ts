// The adapter on a home of its own: detect, doctor and skill sync.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import {
    compareVersions,
    createPiAdapter,
    meetsMinimum,
    MINIMUM_PI,
    npmVersionOf,
    piAgentDir,
    piProtectedPaths,
    SKILL_MARKER,
} from "../src/index.ts";
import { machine, problems, put, read, temporary } from "./support.ts";

describe("Pi's folder and versions", () => {
    test("PI_CODING_AGENT_DIR names the folder; unset or empty is ~/.pi/agent", () => {
        const fallback = path.join("/home/dev", ".pi", "agent");
        assert.equal(piAgentDir({}, "/home/dev"), fallback);
        assert.equal(piAgentDir({ PI_CODING_AGENT_DIR: "" }, "/home/dev"), fallback);
        assert.equal(piAgentDir({ PI_CODING_AGENT_DIR: "/srv/agent" }, "/home/dev"), "/srv/agent");
        assert.equal(piAgentDir({ PI_CODING_AGENT_DIR: "~/other" }, "/home/dev"), "/home/dev/other");
    });

    test("compares versions, a prerelease below its release", () => {
        const ordered = ["0.9.9", "1.4.0-beta.2", "1.4.0-beta.10", "1.4.0", "1.4.1", "1.10.0", "2.0.0"];
        for (const [index, version] of ordered.entries()) {
            assert.equal(compareVersions(version, version), 0, version);
            for (const later of ordered.slice(index + 1)) {
                assert.equal(compareVersions(version, later), -1, `${version} < ${later}`);
                assert.equal(compareVersions(later, version), 1, `${later} > ${version}`);
            }
        }
        assert.deepEqual(
            ["1.6.9", "1.7.0", "1.7.2", "1.7.0-rc.1", undefined, "new"].map((one) => meetsMinimum(one, MINIMUM_PI)),
            [false, true, true, false, false, false],
        );
    });

    test("states a valid semver minimum Pi version", () => {
        assert.match(MINIMUM_PI, /^\d+\.\d+\.\d+$/);
        assert.equal(MINIMUM_PI, "1.7.0");
    });

    test("protects Pi's logins, settings and code, and asks before what Pi loads as instructions", () => {
        const found = piProtectedPaths({ piDir: "/home/dev/.pi/agent", home: "/home/dev" });
        const at = (name: string) => found.find((entry) => entry.path === `/home/dev/.pi/agent/${name}`);
        for (const name of ["auth.json", "mcp-auth.json"]) assert.equal(at(name)?.kind, "secret", name);
        for (const name of ["settings.json", "extensions", "models.json", "jig.json", "npm", "git"]) {
            assert.deepEqual([at(name)?.kind, at(name)?.ask], ["guarded", undefined], name);
        }
        assert.equal(at("skills")?.ask, true);
    });
});

describe("detect", () => {
    test("gives the folder and the version the program says", async () => {
        const { adapter, ctx, calls, piDir } = machine();
        assert.equal(adapter.name, "pi");
        assert.deepEqual(await adapter.detect(ctx.env), { agent: "pi", version: "1.7.2", configDir: piDir });
        assert.deepEqual(calls, ["pi --version"]);
    });

    test("finds a folder without a program, and nothing without either", async () => {
        const { adapter, home } = machine({ version: null });
        const env = { HOME: home, PI_CODING_AGENT_DIR: path.join(home, "pi-home") };
        assert.equal(await adapter.detect(env), undefined);
        mkdirSync(env.PI_CODING_AGENT_DIR);
        const found = await adapter.detect(env);
        assert.partialDeepStrictEqual(found, { agent: "pi", configDir: env.PI_CODING_AGENT_DIR });
        assert.match(found?.detail ?? "", /did not answer/);
        assert.equal(found?.version, undefined);
    });

    test("runs a real program from PATH with its input closed, never from a relative entry", async () => {
        const folder = temporary();
        const program = put(path.join(folder, "bin", "pi"), "#!/bin/sh\ncat >/dev/null\necho 1.6.0\n");
        chmodSync(program, 0o755);
        const adapter = createPiAdapter();
        const env = { HOME: folder, PATH: `${path.dirname(program)}:/usr/bin:/bin` };
        assert.equal((await adapter.detect(env))?.version, "1.6.0");
        const relative = path.relative(process.cwd(), path.dirname(program));
        assert.equal(await adapter.detect({ HOME: folder, PATH: relative }), undefined);
    });
});

describe("doctor", () => {
    const statuses = (lines: Awaited<ReturnType<ReturnType<typeof machine>["adapter"]["doctor"]>>) =>
        lines.map((line) => [line.status, line.label]);

    test("on a fresh machine, says what is missing and what to do, and writes nothing", async () => {
        const { adapter, ctx, files, piDir } = machine();
        const lines = await adapter.doctor(ctx);
        assert.deepEqual(statuses(lines), [
            ["warn", "Jig configuration"],
            ["ok", "Pi"],
            ["ok", "Pi OS sandbox"],
            ["warn", "Pi settings"],
        ]);
        assert.equal(lines.at(-1)?.fix, "Run `jig setup pi` or `pi install npm:@clawdbuilder/jig-pi`");
        for (const file of [files.jig, files.list, piDir]) assert.equal(existsSync(file), false, file);
    });

    test("is all ok after setup", async () => {
        const { adapter, ctx, setUp } = machine();
        await setUp();
        const lines = await adapter.doctor(ctx);
        assert.deepEqual(statuses(problems(lines)), []);
        assert.equal(
            lines.find((line) => line.label === "Pi OS sandbox")?.detail,
            "bwrap 0.9.0, network off; commands typed with ! (user_bash) run outside it",
        );
        assert.deepEqual(statuses(lines), [
            ["ok", "Jig configuration"],
            ["ok", "Pi"],
            ["ok", "Pi OS sandbox"],
            ["ok", "Pi settings"],
        ]);
    });

    test("an OS sandbox that does not start is an error with the fix; one switched off is a warning", async () => {
        const broken = machine({
            probeSandbox: async () => ({
                ok: false,
                backend: "none",
                reason: "bubblewrap (bwrap) is not installed in a trusted system folder",
                fix: "Install bubblewrap (e.g. `sudo apt install bubblewrap`), or set sandbox.enabled: false in jig.json",
            }),
        });
        const failing = (await broken.adapter.doctor(broken.ctx)).find((line) => line.label === "Pi OS sandbox");
        assert.equal(failing?.status, "error");
        assert.match(failing?.detail ?? "", /not installed.*Jig's bash refuses every command$/);
        assert.match(failing?.fix ?? "", /sudo apt install bubblewrap/);

        let probed = false;
        const off = machine({
            probeSandbox: async () => {
                probed = true;
                return { ok: false, backend: "none" };
            },
        });
        put(off.files.jig, JSON.stringify({ sandbox: { enabled: false } }));
        const warned = (await off.adapter.doctor(off.ctx)).find((line) => line.label === "Pi OS sandbox");
        assert.equal(warned?.status, "warn");
        assert.match(warned?.detail ?? "", /sandbox\.enabled is false/);
        assert.equal(probed, false, "a sandbox switched off is not probed");
    });

    test("says no OS sandbox only where Pi is", async () => {
        const { adapter, ctx } = machine({ version: null });
        assert.equal(
            (await adapter.doctor(ctx)).some((line) => line.label === "Pi OS sandbox"),
            false,
        );
    });

    test("tells the older package from Jig for Pi: alone a warning, beside it an error", async () => {
        const { adapter, ctx, files } = machine();
        const settingsLines = async () =>
            (await adapter.doctor(ctx)).filter((line) => line.label.startsWith("Pi settings"));
        put(files.settings, '{ "packages": ["npm:@clawdbuilder/jig"] }');
        let [line] = await settingsLines();
        assert.equal(line?.status, "warn");
        assert.match(line?.detail ?? "", /older Jig v1 package \(npm:@clawdbuilder\/jig\), not @clawdbuilder\/jig-pi/);
        assert.match(line?.fix ?? "", /pi install npm:@clawdbuilder\/jig-pi.*then remove npm:@clawdbuilder\/jig /);
        put(files.settings, '{ "packages": ["npm:@clawdbuilder/jig", "npm:@clawdbuilder/jig-pi"] }');
        [line] = await settingsLines();
        assert.equal(line?.status, "error");
        assert.match(line?.detail ?? "", /lists both npm:@clawdbuilder\/jig-pi and the older @clawdbuilder\/jig/);
        assert.match(line?.fix ?? "", /^Remove npm:@clawdbuilder\/jig from packages in /);
    });

    test("with this Jig's version, names it in the install fix and warns of another one, or none, in Pi's packages", async () => {
        const spec = "npm:@clawdbuilder/jig-pi@0.2.0-beta.1";
        const { adapter, ctx, files } = machine({ packageSpec: spec });
        const fresh = await adapter.doctor(ctx);
        assert.equal(fresh.at(-1)?.fix, `Run \`jig setup pi\` or \`pi install ${spec}\``);
        const versionLine = async () => (await adapter.doctor(ctx)).find((line) => line.label === "Pi package version");

        put(files.settings, '{ "packages": ["npm:@clawdbuilder/jig-pi@0.1.2"] }');
        let line = await versionLine();
        assert.equal(line?.status, "warn");
        assert.match(line?.detail ?? "", /lists Jig for Pi 0\.1\.2; this Jig is 0\.2\.0-beta\.1$/);
        assert.equal(
            line?.fix,
            `Run \`pi install ${spec}\`, then remove npm:@clawdbuilder/jig-pi@0.1.2 from packages in ${files.settings}`,
        );

        put(files.settings, '{ "packages": ["npm:@clawdbuilder/jig-pi"] }');
        line = await versionLine();
        assert.equal(line?.status, "warn");
        assert.match(
            line?.detail ?? "",
            /with no version, so Pi installs whatever is newest; this Jig is 0\.2\.0-beta\.1$/,
        );

        for (const listed of [spec, "git:github.com/ClawdBuilder/jig-pi"]) {
            put(files.settings, JSON.stringify({ packages: [listed] }));
            assert.equal(await versionLine(), undefined, listed);
        }
    });

    test("without a version of its own, says nothing of the version Pi's packages name", async () => {
        const { adapter, ctx, files } = machine();
        put(files.settings, '{ "packages": ["npm:@clawdbuilder/jig-pi@0.1.0"] }');
        const lines = await adapter.doctor(ctx);
        assert.equal(
            lines.some((line) => line.label === "Pi package version"),
            false,
        );
    });

    test("reads the version an npm source names", () => {
        assert.equal(npmVersionOf("npm:@clawdbuilder/jig-pi@1.2.3-rc.1"), "1.2.3-rc.1");
        assert.equal(npmVersionOf(" npm:@clawdbuilder/jig-pi "), null);
        assert.equal(npmVersionOf("npm:@clawdbuilder/jig-pi-other@1.0.0"), undefined);
        assert.equal(npmVersionOf("../jig-pi"), undefined);
    });

    test("warns when Jig for Pi is not the last of Pi's packages", async () => {
        const { adapter, ctx, files } = machine();
        const order = async () => (await adapter.doctor(ctx)).find((line) => line.label === "Pi package order");
        put(files.settings, '{ "packages": [{ "source": "npm:@clawdbuilder/jig-pi" }, "npm:later"] }');
        const line = await order();
        assert.equal(line?.status, "warn");
        assert.match(line?.fix ?? "", /^Move npm:@clawdbuilder\/jig-pi to the end of packages in /);
        put(files.settings, '{ "packages": ["npm:earlier", "npm:@clawdbuilder/jig-pi@0.1.1"] }');
        assert.equal(await order(), undefined);
    });

    test("warns that $JIG_HOME is set", async () => {
        const { adapter, ctx, home } = machine();
        const named = path.join(home, "old-jig");
        const line = (await adapter.doctor({ ...ctx, env: { ...ctx.env, JIG_HOME: named } })).find(
            (one) => one.label === "$JIG_HOME",
        );
        assert.equal(line?.status, "warn");
        assert.ok(line?.detail?.includes(named));
        assert.equal(
            (await adapter.doctor({ ...ctx, env: { ...ctx.env, JIG_HOME: " " } })).some(
                (one) => one.label === "$JIG_HOME",
            ),
            false,
        );
    });

    test("reports a Pi that is too old, missing, silent or without a version", async () => {
        const piLine = async (version: string | null, folder = false) => {
            const { adapter, ctx, piDir } = machine({ version });
            if (folder) mkdirSync(piDir, { recursive: true });
            return (await adapter.doctor(ctx)).find((line) => line.label === "Pi");
        };
        const old = await piLine("1.6.9");
        assert.equal(old?.status, "error");
        assert.match(old?.detail ?? "", /1\.6\.9 is older than 1\.7\.0/);
        assert.equal((await piLine("1.7.0"))?.status, "ok");
        assert.equal((await piLine(null, true))?.status, "warn");
        assert.deepEqual([(await piLine(null))?.status, (await piLine(null))?.fix], ["error", "Install Pi"]);
        assert.equal((await piLine("nightly"))?.status, "warn");
    });

    test("reports settings that are not JSON, quoting nothing from them, and a list that is not one", async () => {
        const { adapter, ctx, files } = machine();
        const pasted = ["pasted", "value", "5b1e"].join("-");
        put(files.settings, `{ "x": "${pasted}", nope`);
        let line = (await adapter.doctor(ctx)).at(-1);
        assert.deepEqual([line?.status, line?.label], ["error", "Pi settings"]);
        assert.match(line?.detail ?? "", /settings\.json: .*not valid JSON/);
        assert.ok(!JSON.stringify(line).includes(pasted));
        put(files.settings, '{ "packages": "npm:@clawdbuilder/jig" }');
        line = (await adapter.doctor(ctx)).at(-1);
        assert.match(line?.detail ?? "", /is not a list/);
        assert.equal(line?.status, "error");
    });

    test("reports each problem of jig.json and of what it extends", async () => {
        const { adapter, ctx, files } = machine();
        put(files.jig, JSON.stringify({ extends: "./company.json" }));
        put(path.join(ctx.configDir, "company.json"), JSON.stringify({ rules: "all" }));
        const lines = await adapter.doctor(ctx);
        assert.match(lines[0]?.detail ?? "", /company\.json: rules/);
        assert.equal(lines[0]?.status, "error");
    });

    test("hints at a ~/.jig/jig.json and one in Pi's folder: a warning without the shared file, else a note", async () => {
        const { adapter, ctx, files, home, piDir } = machine();
        const old = put(path.join(home, ".jig", "jig.json"), "{}");
        const inPi = put(path.join(piDir, "jig.json"), "{}");
        const hints = async () => (await adapter.doctor(ctx)).filter((line) => line.label === "Legacy jig.json");
        let found = await hints();
        assert.deepEqual(
            found.map((line) => line.status),
            ["warn", "warn"],
        );
        for (const [index, file] of [inPi, old].entries()) {
            assert.ok(found[index]?.detail?.includes(file) && found[index]?.detail?.includes(files.jig));
            assert.match(found[index]?.fix ?? "", /^Copy .* and keep .* for Pi$/);
        }
        put(files.jig, "{}\n");
        found = await hints();
        assert.deepEqual(
            found.map((line) => line.status),
            ["info", "info"],
        );
        assert.deepEqual([read(old), read(inPi)], ["{}", "{}"]);
        // With Jig for Pi listed, nothing reads the older files any more.
        put(files.settings, '{ "packages": ["npm:@clawdbuilder/jig-pi"] }');
        found = await hints();
        for (const [index, file] of [inPi, old].entries()) {
            assert.equal(
                found[index]?.detail,
                `${file} is a Jig v1 file that nothing reads now: @clawdbuilder/jig-pi reads ${files.jig}`,
            );
            assert.match(found[index]?.fix ?? "", /^Move what you still want from /);
        }
    });

    test("gives no hint for the canonical file, also under another name", async () => {
        const { adapter, ctx, files, home, piDir } = machine();
        put(files.jig, "{}\n");
        mkdirSync(piDir, { recursive: true });
        symlinkSync(files.jig, path.join(piDir, "jig.json"));
        const named = path.join(home, ".jig");
        put(path.join(named, "jig.json"), "{}");
        const lines = await adapter.doctor({ ...ctx, env: { ...ctx.env, JIG_HOME: named }, configDir: named });
        assert.deepEqual(
            lines.filter((line) => line.label === "Legacy jig.json").map((line) => line.detail?.split(" is not")[0]),
            [path.join(piDir, "jig.json")],
        );
    });
});

describe("syncSkills", () => {
    function sources() {
        const folder = temporary();
        put(path.join(folder, "tracker", "SKILL.md"), "---\nname: tracker\n---\n\n# Tracker\n");
        put(path.join(folder, "tracker", "reference.md"), "More.\n");
        put(path.join(folder, "single.md"), "---\nname: single\n---\nOne file.\n");
        put(path.join(folder, "overlay.md"), "---\nname: ignored\n---\n\nUse PROJ-123 in titles.\n");
        return {
            skills: [
                { name: "tracker", path: path.join(folder, "tracker") },
                { name: "single", path: path.join(folder, "single.md") },
            ],
            overlays: [
                { skill: "tracker", displayName: "Orders team", path: path.join(folder, "overlay.md") },
                { skill: "unrelated", displayName: "Nobody", path: path.join(folder, "overlay.md") },
            ],
        };
    }

    test("copies skills into Pi's folder and appends the matching overlays", async () => {
        const { adapter, piDir } = machine();
        const { skills, overlays } = sources();
        await adapter.syncSkills(skills, overlays);
        await adapter.syncSkills(skills, overlays);
        const at = (...parts: string[]) => path.join(piDir, "skills", ...parts);
        assert.equal(
            read(at("tracker", "SKILL.md")),
            "---\nname: tracker\n---\n\n# Tracker\n\n## Orders team rules\n\nUse PROJ-123 in titles.\n",
        );
        assert.equal(read(at("tracker", "reference.md")), "More.\n");
        assert.equal(read(at("single", "SKILL.md")), "---\nname: single\n---\nOne file.\n");
        await adapter.syncSkills(skills, []);
        assert.doesNotMatch(read(at("tracker", "SKILL.md")), /Orders team/);
        assert.ok(existsSync(at("tracker", SKILL_MARKER)));
    });

    test("follows PI_CODING_AGENT_DIR of the environment it was made with", async () => {
        const folder = temporary();
        const adapter = createPiAdapter({ env: { HOME: folder, PI_CODING_AGENT_DIR: path.join(folder, "agent") } });
        await adapter.syncSkills(sources().skills, []);
        assert.ok(existsSync(path.join(folder, "agent", "skills", "single", "SKILL.md")));
    });

    test("never writes over a skill of the person's, nor into a folder of theirs", async () => {
        for (const mine of ["SKILL.md", "reference.md"]) {
            const target = temporary();
            const { adapter } = machine({ skillsDir: target });
            const { skills, overlays } = sources();
            const file = put(path.join(target, "single", mine), "Mine.\n");
            await assert.rejects(adapter.syncSkills(skills, overlays), /did not write/, mine);
            assert.equal(read(file), "Mine.\n");
            assert.equal(existsSync(path.join(target, "tracker")), false, "nothing is written when one is refused");
        }
    });

    test("leaves unmarked a skill of the person's that has the very same text, and takes an empty folder", async () => {
        const target = temporary();
        const { adapter } = machine({ skillsDir: target });
        const { skills } = sources();
        put(path.join(target, "single", "SKILL.md"), "---\nname: single\n---\nOne file.\n");
        mkdirSync(path.join(target, "tracker"));
        await adapter.syncSkills(skills, []);
        assert.equal(existsSync(path.join(target, "single", SKILL_MARKER)), false);
        assert.ok(existsSync(path.join(target, "tracker", SKILL_MARKER)));
    });

    test("refuses a name that would leave the skills folder", async () => {
        const { adapter } = machine({ skillsDir: temporary() });
        const [first] = sources().skills;
        for (const name of ["..", "../x", "a/b", "a\\b", "/abs", ".hidden", ""]) {
            await assert.rejects(adapter.syncSkills([{ name, path: first?.path ?? "" }], []), /not a skill name/, name);
        }
    });

    test("rewrites frontmatter name to match the configured skill name and notes attached overlays in description", async () => {
        const folder = temporary();
        const target = temporary();
        put(
            path.join(folder, "jira", "SKILL.md"),
            "---\nname: jira\ndescription: Generic Jira helper.\n---\n\n# Jira\n",
        );
        put(path.join(folder, "company-jira.md"), "Use ACME-123 keys.\n");
        const { adapter } = machine({ skillsDir: target });
        await adapter.syncSkills(
            [{ name: "acme-jira", path: path.join(folder, "jira") }],
            [{ skill: "acme-jira", displayName: "Acme", path: path.join(folder, "company-jira.md") }],
        );
        assert.equal(
            read(path.join(target, "acme-jira", "SKILL.md")),
            "---\nname: acme-jira\ndescription: Generic Jira helper. Includes Acme rules.\n---\n\n# Jira\n\n## Acme rules\n\nUse ACME-123 keys.\n",
        );
    });
});
