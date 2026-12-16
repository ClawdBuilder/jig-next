// What the code of the ci tool is allowed to contain. The model supplies a service and a few checked values; the catalog
// supplies every address, project, job and credential; and a write is sent from one place each, once. These tests read the
// sources, because a call cannot show that a path does not exist.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { codeOf, ROOT, sources } from "./support/sources.ts";

const all = sources();
const ciFiles = all.filter(({ file }) => file.startsWith("ci/"));
const where = (pattern: RegExp) => all.filter(({ text }) => pattern.test(codeOf(text))).map(({ file }) => file);
const code = (file: string) => codeOf(all.find((source) => source.file === file)?.text ?? "");
const occurrences = (file: string, pattern: RegExp) => [...code(file).matchAll(pattern)].length;

describe("the requests the adapters make", () => {
    test("leave this process in one file, through jig-core: no adapter calls the network, a transport, a secret store or a sign-in service itself", () => {
        assert.deepEqual(
            where(/\.http\.request\(/).filter((file) => file.startsWith("ci/")),
            ["ci/request.ts"],
        );
        assert.deepEqual(
            where(/\bfetch(?:Impl)?\(/).filter((file) => file.startsWith("ci/")),
            [],
        );
        assert.deepEqual(where(/transports\.request\(/), []);
        assert.deepEqual(where(/secrets\.resolve\(/), []);
        assert.deepEqual(where(/signIn\.headers\(/), []);
    });

    test("never follow a redirect, because it would carry the credential to an address the catalog never named", () => {
        // jig-core's request never follows one (its own tests prove it); no adapter asks for it.
        assert.deepEqual(
            where(/redirect\s*:/).filter((file) => file.startsWith("ci/")),
            [],
        );
        assert.deepEqual(where(/redirect:\s*"follow"/), []);
        // The request is Jig's `http.request`, which the runtime sends with redirects off.
        assert.match(code("ci/request.ts"), /jig\.http\.request\(/);
        const client = readFileSync(path.join(ROOT, "packages", "runtime", "src", "http.ts"), "utf8");
        assert.match(client, /redirect: "manual"/);
        assert.doesNotMatch(client, /redirect:\s*"follow"/);
    });

    test("only ever read, or POST: no other method exists", () => {
        assert.match(code("ci/request.ts"), /method: "GET" \| "POST"/);
        assert.deepEqual(where(/["'`](?:PUT|PATCH|DELETE)["'`]/), []);
        assert.deepEqual(where(/method: "POST"/), ["ci/concourse-api.ts", "ci/gitlab-api.ts", "ci/jenkins-api.ts"]);
    });

    test("name where the credential comes from in that file only: a header name of a sign-in is written once, and no value is built", () => {
        assert.deepEqual(where(/PRIVATE-TOKEN/), ["ci/request.ts"]);
        assert.deepEqual(where(/\bbearer:/), ["ci/request.ts"]);
        assert.deepEqual(where(/basic: \{ user:/), ["ci/request.ts"]);
        assert.deepEqual(where(/authorization:\s*`/i), []);
        assert.deepEqual(
            where(/Buffer\.from\(/).filter((file) => file.startsWith("ci/")),
            [],
        );
    });

    test("take the address from the catalog: no adapter writes a host of its own", () => {
        assert.deepEqual(
            where(/https?:\/\/[a-z]/i).filter((file) => file.startsWith("ci/") && !file.endsWith("config.ts")),
            [],
        );
    });
});

describe("the writes", () => {
    test("GitHub has one: gh run rerun, sent through ghWrite, which never repeats it", () => {
        assert.deepEqual(where(/ghWrite\(/), ["ci/gh.ts", "ci/github-rerun.ts"]);
        assert.equal(occurrences("ci/github-rerun.ts", /ghWrite\(/g), 1);
        assert.match(code("ci/github-rerun.ts"), /ghWrite\(\s*"gh run rerun"/);
    });

    test("GitLab has two, each sent once: the retry of a pipeline and the creation of one", () => {
        assert.equal(occurrences("ci/gitlab.ts", /api\.post\(/g), 2);
        assert.match(code("ci/gitlab.ts"), /api\.post\(`\/pipelines\/\$\{id\}\/retry`\)/);
        assert.match(code("ci/gitlab.ts"), /api\.post\("\/pipeline"/);
    });

    test("Jenkins has one, sent once, after a crumb that was asked for before anything was sent", () => {
        assert.equal(occurrences("ci/jenkins.ts", /api\.start\(/g), 1);
        assert.ok(code("ci/jenkins.ts").indexOf("await api.crumb()") < code("ci/jenkins.ts").indexOf("api.start("));
    });

    test("Concourse has one, sent once: the start of the job, with no body", () => {
        assert.equal(occurrences("ci/concourse.ts", /api\.trigger\(/g), 1);
        assert.match(code("ci/concourse-api.ts"), /method: "POST", path: `\$\{job\}\/builds` \}/);
        assert.deepEqual(
            where(/\.trigger\(\)/).filter((file) => file.startsWith("ci/")),
            ["ci/concourse.ts"],
        );
    });

    test("none is sent again by a retry loop: the adapters have no loop around a send", () => {
        for (const file of [
            "ci/gitlab.ts",
            "ci/jenkins.ts",
            "ci/concourse.ts",
            "ci/github-actions.ts",
            "ci/github-rerun.ts",
            "ci/request.ts",
            "ci/lost.ts",
        ]) {
            assert.doesNotMatch(
                code(file),
                /\b(?:while|for)\s*\([^)]*\)\s*\{[^}]*(?:post|start|trigger|ghWrite)\(/,
                file,
            );
        }
    });

    test("the tool sends a plan only after comparing it with the preview the user approved", () => {
        assert.match(
            code("ci/tool.ts"),
            /checkUnchanged\(seen, call, planned\);\s*const outcome = await planned\.send\(\);/,
        );
        assert.equal(occurrences("ci/tool.ts", /\.send\(\)/g), 1);
        assert.deepEqual(where(/\.send\(\)/), ["ci/tool.ts"]);
    });

    test("every send ends a lost reply with one read and no second send", () => {
        for (const file of ["ci/gitlab.ts", "ci/jenkins.ts", "ci/concourse.ts", "ci/github-rerun.ts"])
            assert.match(code(file), /afterLostReply\(/, file);
        assert.doesNotMatch(code("ci/lost.ts"), /post|start|ghWrite|send/);
    });
});

describe("the watch", () => {
    test("reads the catalog when it polls: no spec field holds an address, a project or a credential", () => {
        for (const file of [
            "ci/github-watch.ts",
            "ci/gitlab-watch.ts",
            "ci/jenkins-watch.ts",
            "ci/concourse-watch.ts",
        ]) {
            const interfaces = code(file).match(/export interface \w+Spec \{[^}]*\}/s)?.[0] ?? "";
            assert.ok(interfaces.length > 0, file);
            assert.doesNotMatch(interfaces, /\b(?:url|project|job|repo|token|auth)\b/, file);
        }
    });
});

describe("the files of the ci tool", () => {
    test("hold no state of their own: no `let`, and no empty collection or object made once at module level", () => {
        for (const { file } of ciFiles) {
            const source = code(file);
            assert.doesNotMatch(source, /^(?:export )?(?:let|var) /m, file);
            assert.doesNotMatch(
                source,
                /^(?:export )?const \w+(?::[^=\n]+)? = (?:new (?:Map|Set|WeakMap|WeakSet|Array)\(\s*\)|\[\]|\{\})/m,
                file,
            );
        }
    });

    test("are each at most 500 lines, so that the file-size check of the repository passes", () => {
        const long = ciFiles.filter(({ text }) => text.split("\n").length > 500).map(({ file }) => file);
        assert.deepEqual(long, []);
    });

    test("GitHub Actions is split by what it does, so that no file grows past the limit again", () => {
        for (const file of [
            "ci/github-actions.ts",
            "ci/github-target.ts",
            "ci/github-read.ts",
            "ci/github-log.ts",
            "ci/github-rerun.ts",
        ]) {
            assert.ok(
                ciFiles.some((source) => source.file === file),
                file,
            );
        }
        assert.ok((ciFiles.find(({ file }) => file === "ci/github-actions.ts")?.text.split("\n").length ?? 0) < 120);
    });
});
