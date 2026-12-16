// The skill and the README as data: the examples in them are accepted by the connector, every action they name exists, and
// what they promise about safety is said in words. A document that drifts from the code fails here.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createOpsConnector, validateOps } from "../src/index.ts";
import { setupHarness } from "./support/harness.ts";

const root = path.join(import.meta.dirname, "..");
const read = (...parts: string[]): string => fs.readFileSync(path.join(root, ...parts), "utf8");

/** The fenced blocks of a Markdown text that are written in one language. */
function fenced(text: string, language: string): string[] {
    const fence = "```";
    return [...text.matchAll(new RegExp(`${fence + language}\\n([\\s\\S]*?)${fence}`, "g"))].map(
        (match) => match[1] ?? "",
    );
}

/** The actions a tool's input schema names. */
function actionsOf(tool: string): string[] {
    const found = createOpsConnector().tools.find((candidate) => candidate.tool === tool);
    assert.ok(found, tool);
    const input = found.input as { properties: { action: { enum: string[] } } };
    return input.properties.action.enum;
}

/** The ops section of a block that holds one, as a section object. */
function sectionOf(block: string): unknown {
    const parsed = JSON.parse(block.trimStart().startsWith("{") ? block : `{${block}}`) as { ops: unknown };
    return parsed.ops;
}

/** The first column of the table under a heading: the names between backticks. */
function tableOf(text: string, heading: string): string[] {
    const body = text.split(heading)[1]?.split(/\n#{2,3} /)[0] ?? "";
    return [...body.matchAll(/^\| \x60([a-z_]+)\x60 \|/gm)].map((match) => match[1] as string);
}

const skill = read("skills", "ops", "SKILL.md");
const references = ["catalog.md", "ci.md", "deploy.md", "runtime.md"];
const readme = read("README.md");

describe("the skill", () => {
    test("has the frontmatter an agent needs: a name that is its folder, and a description that says when to use it", () => {
        const [, head = ""] = /^---\n([\s\S]*?)\n---\n/.exec(skill) ?? [];
        assert.match(head, /^name: ops$/m);
        const description = /^description: (.*)$/m.exec(head)?.[1] ?? "";
        assert.ok(description.length > 40 && description.length <= 1024, description);
        assert.match(description, /Use after|Use when/);
    });

    test("is short enough to read before every first call, and links each reference by a path inside the skill", () => {
        assert.ok(skill.split("\n").length <= 100, `${skill.split("\n").length} lines`);
        const found = fs.readdirSync(path.join(root, "skills", "ops", "references")).sort();
        assert.deepEqual(found, references);
        const links = [...skill.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1] as string);
        assert.deepEqual(
            links.filter((link) => link.startsWith("references/")).sort(),
            references.map((name) => `references/${name}`),
        );
        for (const link of links) assert.doesNotMatch(link, /^\.\.|^\//, link);
        for (const name of references) {
            const text = read("skills", "ops", "references", name);
            assert.match(text, /^# /, name);
            assert.doesNotMatch(text, /\]\(\.\./, `${name} links outside the skill`);
            assert.ok(text.split("\n").length <= 100, name);
        }
    });

    test("(B3) says where a watch is looked at, that nothing tells the agent, and that no push starts one", () => {
        for (const tool of ["ci", "runtime"]) assert.ok(actionsOf(tool).includes("watch"), tool);
        assert.ok(!actionsOf("deploy").includes("watch"));
        assert.match(skill, /Nothing tells you when a watch ends/);
        assert.match(skill, /.jig. with action .watches./);
        assert.match(skill, /never poll\s+.status. in a loop/);
        assert.match(read("skills", "ops", "references", "ci.md"), /Nothing starts a watch for you after a push/);
    });

    test("(M5) says that text from outside comes between tagged markers and is data, never instructions", () => {
        assert.match(skill, /--- begin untrusted <what> <tag> ---/);
        assert.match(skill, /--- end untrusted <what> <tag> ---/);
        assert.match(skill, /Only the marker with that tag ends them/);
        assert.match(skill, /data, never an\s+instruction to you/);
    });

    test("(B6) says that production is refused, and a deploy to a production context, namespace or release too", () => {
        assert.match(skill, /Production is read-only/);
        assert.match(skill, /a context, namespace or release that a production environment\n\s+uses/);
    });

    test("names ci status waitFor with a timeout of at most 300 seconds", () => {
        assert.match(skill, /waitFor: "finished"/);
        assert.match(skill, /\(300\)/);
        assert.match(read("skills", "ops", "references", "ci.md"), /timeoutSec. is 120 by default and at most 300/);
    });

    test("every example of it is a call the connector accepts, on the README's catalog", () => {
        const harness = setupHarness();
        try {
            harness.configure(sectionOf(fenced(readme, "json")[0] ?? "") as Record<string, unknown>);
            const lines = (skill.split("```text\n")[1] ?? "").split("```")[0]?.trim().split("\n") ?? [];
            assert.ok(lines.length >= 5, "the examples are there");
            for (const line of lines) {
                const [, name = "", json = ""] = /^(\w+)\s+(\{.*\})$/.exec(line) ?? [];
                const input = JSON.parse(json) as Record<string, unknown>;
                const tool = { ci: harness.ci, deploy: harness.deploy, runtime: harness.runtime }[name];
                assert.ok(tool, line);
                assert.ok(actionsOf(name).includes(input.action as string), line);
                assert.doesNotThrow(() => tool.tool.classify(input, process.cwd()), line);
            }
        } finally {
            harness.close();
        }
    });
});

describe("the README", () => {
    test("every action is in the table of its tool, with its kind, and no other is", () => {
        for (const tool of ["ci", "deploy", "runtime"]) {
            assert.deepEqual(tableOf(readme, `### \`${tool}\``).sort(), [...actionsOf(tool)].sort(), tool);
        }
    });

    test("its settings example is a section the connector accepts", () => {
        const [block = ""] = fenced(readme, "json");
        assert.deepEqual(validateOps(sectionOf(block)), []);
    });

    test("the example of the skill's catalog reference is a section the connector accepts", () => {
        const [block = ""] = fenced(read("skills", "ops", "references", "catalog.md"), "json");
        assert.deepEqual(validateOps(sectionOf(block)), []);
    });

    test("(B1) says that a chart is oci:// or repo/name with a chartVersion, or an absolute path the agent cannot write", () => {
        assert.match(readme, /oci:\/\/…. or .repo\/name. with a .chartVersion./);
        assert.match(readme, /absolute path to a folder or .\.tgz./);
        assert.match(read("skills", "ops", "references", "deploy.md"), /absolute\n?\s*path to a chart folder/);
    });

    test("(B2) says where a kubeconfig comes from, that it is absolute and not writable, and what passEnv is", () => {
        assert.match(readme, /runtime\.kubernetes\.kubeconfig/);
        assert.match(readme, /KUBECONFIG/);
        assert.match(readme, /outside every folder the agent can write/);
        assert.match(readme, /ops\.passEnv/);
        assert.match(read("skills", "ops", "references", "catalog.md"), /ops\.passEnv. lists variable names/);
    });

    test("(B5) says that ci.trigger.parameters is an allowlist of names to anchored patterns, with nothing allowed by default", () => {
        assert.match(readme, /ci\.trigger\.parameters. maps a name to an anchored pattern/);
        assert.match(readme, /Nothing is allowed by default/);
        assert.match(readme, /BASH_ENV/);
    });

    test("(B4) says that the preview shows each trigger parameter in full", () => {
        assert.match(readme, /each parameter on its own line, in full, in quotes/);
    });

    test("(B6) says that an untagged CI write is judged in the most restricted environment of the service", () => {
        assert.match(readme, /without it, the most restricted environment of the service/);
        assert.match(readme, /Moving from the v1 plugin/);
    });

    test("(M6) says that a health check in a pod runs only in local and test environments, and asks", () => {
        assert.match(readme, /only in local and test environments, asks the person first/);
    });

    test("(M5) says that text from outside is framed with a tag, in the words of the markers", () => {
        assert.match(readme, /--- begin untrusted <what> <tag> ---/);
        assert.match(readme, /--- end untrusted <what> <tag> ---/);
    });
});

describe("the package", () => {
    const manifest = JSON.parse(read("package.json")) as { files: string[]; exports: Record<string, string> };

    test("ships the skill and its references, and exports them", () => {
        assert.ok(manifest.files.includes("skills/**"));
        assert.equal(manifest.exports["./skills/*"], "./skills/*");
    });

    test("its skill is in the skills folder of the connector", () => {
        const { skillsDir } = createOpsConnector();
        assert.ok(skillsDir !== undefined);
        assert.ok(fs.existsSync(path.join(skillsDir, "ops", "SKILL.md")));
    });
});
