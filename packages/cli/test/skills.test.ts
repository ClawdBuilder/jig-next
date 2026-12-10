// `skills sync`: the built-in connectors' skills, and sources and overlays from `jig.json`, the files it extends and the
// flags, into a Claude Code skills folder of the test's own.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { BUILT_INS, builtInSkillDir, resolvePackageFile } from "../src/built-ins.ts";
import { machine, read, readJson } from "./support.ts";
import type { Machine } from "./support.ts";

const REPOSITORY = path.resolve(import.meta.dirname, "../../..");
/** A built-in connector's skill in this repository. */
const builtInDir = (name: string) => path.join(REPOSITORY, "connectors", name, "skills", name);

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
/** The skill folders in Claude Code's skills folder. */
const skillsIn = (m: Machine) => {
    const folder = path.join(m.claudeDir, "skills");
    return existsSync(folder) ? readdirSync(folder).sort() : [];
};
const marked = (m: Machine, name: string) => existsSync(path.join(m.claudeDir, "skills", name, ".jig-skill"));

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
        // The built-ins nobody named come first; the company's review takes the built-in review's place.
        assert.deepEqual(report.sources, [
            { name: "git-forge", path: builtInDir("git-forge"), origin: "built-in" },
            { name: "workflow", path: builtInDir("workflow"), origin: "built-in" },
            { name: "review", path: path.join(m.configDir, "skills/review"), origin: "configured" },
            { name: "deploy", path: path.join(m.home, "mine/deploy.md"), origin: "configured" },
            { name: "notes", path: path.join(m.cwd, "local/notes.md"), origin: "configured" },
        ]);
        assert.equal(read(synced(m, "git-forge")), read(path.join(builtInDir("git-forge"), "SKILL.md")));
        assert.ok(marked(m, "git-forge"));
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
        assert.match(result.stdout, /Synced 4 skills with 1 overlay into claude-code:/);
        assert.match(result.stdout, /overlay {2}review \(Orders\)/);
        assert.match(result.stdout, /skill {4}git-forge {2}from .*\(built-in\)/);
        assert.match(result.stderr, /an overlay is for the skill nothing, which has no source/);
    });

    test("with nothing to sync says so, whether or not an agent is there", async () => {
        const m = machine();
        m.settings({ skills: { builtIns: false } });
        for (const adapters of [m.adapters(null), m.adapters()]) {
            const result = await m.run(["skills", "sync"], { adapters });
            assert.equal(result.code, 0);
            assert.match(result.stdout, /No skills to sync: the built-in skills are off/);
        }
        assert.deepEqual(skillsIn(m), []);
    });

    test("with only the built-in skills and no agent, says so and exits 0", async () => {
        const m = machine();
        m.settings({});
        const result = await m.run(["skills", "sync"], { adapters: m.adapters(null) });
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /No supported agent was detected; the built-in skills were not synced/);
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

describe("skills sync: the built-in connectors' skills", () => {
    test("an empty jig.json syncs git-forge, workflow and review, and not jira or logs", async () => {
        const m = machine();
        m.settings({});
        const result = await m.run(["skills", "sync", "--json"]);
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(skillsIn(m), ["git-forge", "review", "workflow"]);
        for (const name of ["git-forge", "review", "workflow"]) {
            assert.ok(marked(m, name), name);
            assert.equal(read(synced(m, name)), read(path.join(builtInDir(name), "SKILL.md")), name);
        }
        assert.deepEqual(
            result.json().sources.map((one: any) => [one.name, one.origin]),
            [
                ["git-forge", "built-in"],
                ["workflow", "built-in"],
                ["review", "built-in"],
            ],
        );
    });

    test("jira and logs come with their section, in an extended file or your own, matching runtime section defaults", async () => {
        const m = machine();
        m.put(path.join(m.root, "company/jig.json"), { jira: { site: "https://jira.example.com" } });
        m.settings({ extends: path.join(m.root, "company/jig.json"), logs: { backend: "loki" } });
        assert.equal((await m.run(["skills", "sync"])).code, 0);
        assert.deepEqual(skillsIn(m), ["git-forge", "jira", "logs", "review", "workflow"]);

        // Matching `packages/runtime/src/section-defaults.ts`: a top-level `null` does not erase an extended section,
        // so the tool stays active and its skill stays on; `skills.builtIns.jira: false` turns the skill off.
        const other = machine();
        other.put(path.join(other.root, "company/jig.json"), { jira: { site: "https://jira.example.com" } });
        other.settings({ extends: path.join(other.root, "company/jig.json"), jira: null });
        const result = await other.run(["skills", "sync", "--json"]);
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(skillsIn(other), ["git-forge", "jira", "review", "workflow"]);

        const emptyNull = machine();
        emptyNull.settings({ jira: null });
        assert.equal((await emptyNull.run(["skills", "sync"])).code, 0);
        assert.deepEqual(skillsIn(emptyNull), ["git-forge", "review", "workflow"]);
    });

    test("builtIns turns each one on or off, false turns them all off, and yours wins over the company's", async () => {
        const cases: [unknown, unknown, string[]][] = [
            [undefined, { review: false }, ["git-forge", "workflow"]],
            [undefined, { jira: true }, ["git-forge", "jira", "review", "workflow"]],
            [undefined, false, []],
            [false, { "git-forge": true }, ["git-forge"]],
            [{ workflow: false }, { workflow: true }, ["git-forge", "review", "workflow"]],
        ];
        for (const [company, mine, expected] of cases) {
            const m = machine();
            m.put(
                path.join(m.root, "company/jig.json"),
                company === undefined ? {} : { skills: { builtIns: company } },
            );
            m.settings({ extends: path.join(m.root, "company/jig.json"), skills: { builtIns: mine } });
            const result = await m.run(["skills", "sync"]);
            assert.equal(result.code, 0, result.stderr);
            assert.deepEqual(skillsIn(m), expected, JSON.stringify([company, mine]));
        }
    });

    test("an overlay needs no source for a built-in skill", async () => {
        const m = machine();
        m.put(path.join(m.configDir, "overlays/git.md"), "---\nname: x\n---\nUse the main branch.\n");
        m.settings({ skills: { overlays: [{ skill: "git-forge", displayName: "Acme", path: "overlays/git.md" }] } });
        const result = await m.run(["skills", "sync"]);
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /Synced 3 skills with 1 overlay into claude-code:/);
        const text = read(synced(m, "git-forge"));
        assert.match(text, /\n## Acme rules\n\nUse the main branch\.\n$/);
        assert.match(text, /^description: .*Includes Acme rules\.$/m);
    });

    test("builtIn gives a built-in skill a name of the company's, in place of its own", async () => {
        const m = machine();
        m.put(path.join(m.configDir, "overlays/review.md"), "Ask for two reviewers.\n");
        m.settings({
            skills: {
                sources: [{ name: "acme-review", builtIn: "review" }],
                overlays: [{ skill: "acme-review", displayName: "Acme", path: "overlays/review.md" }],
            },
        });
        const result = await m.run(["skills", "sync", "--json"]);
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(skillsIn(m), ["acme-review", "git-forge", "workflow"]);
        const text = read(synced(m, "acme-review"));
        assert.match(text, /^name: acme-review$/m);
        assert.match(text, /## Acme rules\n\nAsk for two reviewers\./);
        assert.deepEqual(result.json().sources.at(-1), {
            name: "acme-review",
            path: builtInDir("review"),
            origin: "configured",
            builtIn: "review",
        });
    });

    test("builtIns turns off only the built-in nobody named, never a source that names it", async () => {
        const m = machine();
        m.settings({ skills: { sources: [{ name: "acme-review", builtIn: "review" }], builtIns: { review: false } } });
        assert.equal((await m.run(["skills", "sync"])).code, 0);
        assert.deepEqual(skillsIn(m), ["acme-review", "git-forge", "workflow"]);
    });

    test("leaves a built-in skill out where a skill of the person's has its name, and syncs the rest", async () => {
        const m = machine();
        m.settings({});
        m.put(synced(m, "review"), "the person's own");
        const result = await m.run(["skills", "sync", "--json"]);
        assert.equal(result.code, 0, result.stderr);
        assert.equal(read(synced(m, "review")), "the person's own");
        assert.ok(!marked(m, "review"));
        assert.ok(marked(m, "git-forge") && marked(m, "workflow"));
        assert.match(
            result.stderr,
            /the built-in skill review was not synced into claude-code: .*Jig did not write.*skills\.builtIns\.review to false/,
        );
        const [agent] = result.json().agents;
        assert.equal(agent.ok, true);
        assert.deepEqual(
            agent.skipped.map((one: any) => one.name),
            ["review"],
        );
        const said = await m.run(["skills", "sync"]);
        assert.match(said.stdout, /Synced 2 skills with 0 overlays into claude-code:/);
        assert.doesNotMatch(said.stdout, /skill {4}review/);
    });

    test("a source that names a built-in is the person's choice: a skill of theirs in the way fails the sync", async () => {
        const m = machine();
        m.settings({ skills: { sources: [{ name: "review", builtIn: "review" }] } });
        m.put(synced(m, "review"), "the person's own");
        const result = await m.run(["skills", "sync"]);
        assert.equal(result.code, 1);
        assert.match(result.stderr, /were not synced into claude-code: .*Jig did not write/);
        assert.equal(read(synced(m, "review")), "the person's own");
        assert.deepEqual(skillsIn(m), ["review"], "nothing is written when a named one is refused");
    });

    test("refuses a source or builtIns written wrong, and syncs nothing", async () => {
        const m = machine();
        for (const skills of [
            { sources: [{ name: "a", path: "x", builtIn: "review" }] },
            { sources: [{ name: "a" }] },
            { sources: [{ name: "a", builtIn: "billing" }] },
            { sources: [{ name: "a", builtIn: 3 }] },
            { builtIns: true },
            { builtIns: { review: "no" } },
            { builtIns: { billing: false } },
            { builtIns: [] },
            { sources: [], builtin: false },
        ]) {
            m.settings({ skills });
            const result = await m.run(["skills", "sync"]);
            assert.equal(result.code, 1, JSON.stringify(skills));
            assert.match(result.stderr, /jig: skills/, JSON.stringify(skills));
            assert.match(result.stderr, /nothing was synced/);
        }
        assert.ok(!existsSync(m.claudeDir));
    });

    test("a built-in that is not installed is left out, unless a source names it", async () => {
        const m = machine();
        const resolve = (specifier: string) => {
            if (specifier.startsWith("@clawdbuilder/jig-review/")) throw new Error("Cannot find module");
            return resolvePackageFile(specifier);
        };
        m.settings({});
        const left = await m.run(["skills", "sync"], { resolvePackageFile: resolve });
        assert.equal(left.code, 0, left.stderr);
        assert.match(
            left.stderr,
            /the built-in skill review is not installed \(@clawdbuilder\/jig-review\); reinstall Jig; it is left out/,
        );
        assert.deepEqual(skillsIn(m), ["git-forge", "workflow"]);

        const n = machine();
        n.settings({ skills: { sources: [{ name: "acme-review", builtIn: "review" }] } });
        const named = await n.run(["skills", "sync"], { resolvePackageFile: resolve });
        assert.equal(named.code, 1);
        assert.match(named.stderr, /skills\.sources acme-review: the built-in skill review is not installed/);
        assert.ok(!existsSync(n.claudeDir));
    });

    test("warns of a source copied from a built-in skill that is synced beside it", async () => {
        const m = machine();
        m.put(
            path.join(m.home, "clone/git-forge/SKILL.md"),
            "---\nname: git-forge\ndescription: Old copy.\n---\n\nOld.\n",
        );
        m.settings({ skills: { sources: [{ name: "acme-git-forge", path: "~/clone/git-forge" }] } });
        const result = await m.run(["skills", "sync"]);
        assert.equal(result.code, 0, result.stderr);
        assert.match(
            result.stderr,
            /skills\.sources acme-git-forge looks like a copy of the built-in git-forge skill, which is synced too: write \{ "name": "acme-git-forge", "builtIn": "git-forge" \}/,
        );
        // A copy under the built-in's own name takes its place, and is no warning.
        m.settings({ skills: { sources: [{ name: "git-forge", path: "~/clone/git-forge" }] } });
        const same = await m.run(["skills", "sync"]);
        assert.doesNotMatch(same.stderr, /looks like a copy/);
        assert.match(read(synced(m, "git-forge")), /Old\./);
    });

    test("says how to turn on a built-in skill that an overlay is for", async () => {
        const m = machine();
        m.put(path.join(m.configDir, "overlays/jira.md"), "Use PROJ keys.\n");
        m.settings({ skills: { overlays: [{ skill: "jira", displayName: "Acme", path: "overlays/jira.md" }] } });
        const result = await m.run(["skills", "sync"]);
        assert.equal(result.code, 0, result.stderr);
        assert.match(
            result.stderr,
            /an overlay is for jira, a built-in skill that is off; it is left out\. To have it, add a "jira" section to jig\.json or set skills\.builtIns\.jira to true/,
        );
        assert.ok(!existsSync(synced(m, "jira")));
    });
});

describe("the built-in skills table", () => {
    test("each built-in is a build-time dependency of the CLI, and exports its skills folder", () => {
        const cli = readJson(path.join(REPOSITORY, "packages/cli/package.json"));
        for (const { name, packageName } of BUILT_INS) {
            // The published CLI is a bundle with the skills copied in, so a connector is needed only to build it.
            assert.equal(cli.devDependencies[packageName], cli.version, packageName);
            const manifest = readJson(path.join(REPOSITORY, "connectors", name, "package.json"));
            assert.equal(manifest.name, packageName);
            assert.equal(manifest.exports["./skills/*"], "./skills/*", packageName);
            assert.ok(manifest.files.includes("skills/**"), packageName);
        }
    });

    test("each one's skill is the folder its connector says it has", async () => {
        const factories: Record<string, [string, string]> = {
            "git-forge": ["@clawdbuilder/jig-git-forge", "createGitForgeConnector"],
            logs: ["@clawdbuilder/jig-logs", "createLogsConnector"],
            jira: ["@clawdbuilder/jig-jira", "createJiraConnector"],
            workflow: ["@clawdbuilder/jig-workflow", "createWorkflowConnector"],
            review: ["@clawdbuilder/jig-review", "createReviewConnector"],
            mongo: ["@clawdbuilder/jig-mongo", "createMongoConnector"],
            api: ["@clawdbuilder/jig-api", "createApiConnector"],
            ops: ["@clawdbuilder/jig-ops", "createOpsConnector"],
        };
        assert.deepEqual(Object.keys(factories).sort(), BUILT_INS.map((one) => one.name).sort());
        for (const connector of BUILT_INS) {
            const [specifier, factory] = factories[connector.name] ?? assert.fail(connector.name);
            assert.equal(specifier, connector.packageName);
            const made = (await import(specifier))[factory]();
            const found = builtInSkillDir(connector);
            assert.ok("dir" in found, connector.name);
            assert.equal(found.dir, path.join(made.skillsDir, connector.name));
            assert.ok(existsSync(path.join(found.dir, "SKILL.md")));
        }
    });
});
