// What the code of the connector is allowed to contain. The model supplies a call; the configuration supplies every address
// and credential; Jig is reached only through what it hands in; a write is sent from one place each, once; and one file
// starts a program. These tests read the sources, because a call cannot show that a path does not exist.
import assert from "node:assert/strict";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const connector = path.join(here, "..");
const src = path.join(connector, "src");
const files = fs.readdirSync(src).filter((name) => name.endsWith(".ts"));

/** The code of a file with its comments and strings taken out, so a word in a comment is not a use. */
function codeOf(text: string): string {
    return text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1")
        .replace(/`(?:[^`\\]|\\.)*`/g, "``")
        .replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
}
const sources = files.map((file) => ({ file, text: fs.readFileSync(path.join(src, file), "utf8") }));
const read = (file: string): string => fs.readFileSync(path.join(src, file), "utf8");
const where = (pattern: RegExp, raw = false): string[] =>
    sources.filter(({ text }) => pattern.test(raw ? text : codeOf(text))).map(({ file }) => file);

/** Every module a file imports, by value or by type. */
const importsOf = (text: string): string[] =>
    [...text.matchAll(/^(?:import|export)\b[^;]*?from "([^"]+)";/gms)].map((match) => match[1] as string);

describe("what the connector reaches", () => {
    test("only driver.ts loads the driver, and only when a connection is opened", () => {
        assert.deepEqual(where(/from "mongodb"|import\("mongodb"\)/, true).sort(), ["driver.ts"]);
        assert.match(read("driver.ts"), /import type \* as Mongo from "mongodb"/);
        assert.match(read("driver.ts"), /await import\("mongodb"\)/);
    });

    test("Jig is reached through its protocol and its runtime only: no other package's files, no global", () => {
        const allowed = /^(?:\.\/[a-z-]+\.ts|node:[a-z:/]+|mongodb|@clawdbuilder\/jig-(?:protocol|runtime))$/;
        for (const { file, text } of sources) {
            for (const name of importsOf(text)) assert.match(name, allowed, `${file} imports ${name}`);
        }
        assert.deepEqual(where(/\bglobalThis\b|Symbol\.for\(/), []);
        // The connector's own JigApi comes in at registration and in each call, and is never kept anywhere else.
        assert.deepEqual(where(/\bapi = given\b/), ["connector.ts"]);
    });

    test("no file starts a process but through Jig's exec, from one file, and none uses a shell or evaluates a string", () => {
        assert.deepEqual(where(/child_process|\bspawn\(|\bexecFile|\bexecSync\(/), []);
        assert.deepEqual(where(/exec\.run\(/), ["session.ts"]);
        assert.deepEqual(where(/\.run\("ssh"/, true), ["route.ts"]);
        assert.deepEqual(where(/\bshell\s*:|\beval\(|new Function\(/), []);
    });

    test("a secret is resolved in one file, and a password is handed to the driver and to nothing else", () => {
        assert.deepEqual(where(/secrets\.resolve\(/), ["session.ts"]);
        // The configuration holds the reference, the session resolves it, and the driver is the only one that uses the value.
        assert.deepEqual(where(/\.password\b/).sort(), ["connection.ts", "driver.ts", "session.ts"]);
    });
});

describe("a write is sent once", () => {
    test("the driver never sends a write again, and no call of the backend sits in a retry loop", () => {
        assert.match(read("driver.ts"), /retryWrites: false/);
        assert.match(read("driver.ts"), /retryReads: false/);
        assert.deepEqual(
            where(/\b(?:retry|attempt)\w*\s*[<+]/).filter((file) => file !== "route.ts" && file !== "ports.ts"),
            [],
            "only the wait for a local port loops",
        );
        for (const file of ["writes.ts", "tool.ts"]) {
            assert.doesNotMatch(
                codeOf(read(file)),
                /\b(?:while|for)\s*\([^)]*\)\s*\{[^}]*(?:backend\.(?:update|insert|remove|bulk|replace|createIndex|dropIndex)|\.send\()/,
                file,
            );
        }
    });

    test("each write is sent from one place: the backend's write calls are made in writes.ts only, once each", () => {
        const writes = codeOf(read("writes.ts"));
        const count = (pattern: RegExp): number => [...writes.matchAll(pattern)].length;
        for (const call of ["insert", "update", "replace", "remove", "bulk", "createIndex", "dropIndex"]) {
            assert.equal(count(new RegExp(`backend\\.${call}\\(`, "g")), 1, call);
        }
        assert.deepEqual(where(/\bbackend\.(?:insert|update|replace|remove|bulk|createIndex|dropIndex)\(/), [
            "writes.ts",
        ]);
    });

    test("the tool sends a write only after comparing its fingerprint with the preview the person saw, and once", () => {
        const tool = codeOf(read("tool.ts"));
        assert.match(tool, /guard\(seen, run\.label, prepared\);/);
        assert.ok(tool.indexOf("guard(seen") < tool.indexOf("prepared.send(req)"));
        assert.equal([...tool.matchAll(/prepared\.send\(/g)].length, 1);
        assert.equal([...tool.matchAll(/prepared\.verify\(/g)].length, 1);
        // The preview the person saw comes with the call; the tool never looks it up anywhere else.
        assert.match(tool, /runWrite\(call\.seen,/);
    });

    test("production writes are refused through the kind of the environment, before the call is planned", () => {
        const tool = codeOf(read("tool.ts"));
        assert.match(tool, /kindOf\(call\.environment\)/);
        assert.ok(tool.indexOf("production && (") < tool.indexOf("planCall(call, access,"));
    });
});

describe("the access lists", () => {
    test("only access.ts knows the names that are always denied, and the system databases", () => {
        assert.deepEqual(where(/pass\(\?:word\|wd\)/, true), ["access.ts"]);
        assert.deepEqual(where(/"admin", "local", "config"/, true), ["access.ts"]);
    });

    test("a call is planned in one place: plan.ts, which scans for JavaScript first", () => {
        const plan = codeOf(read("plan.ts"));
        assert.ok(plan.indexOf("scanJavaScript(") < plan.indexOf("checkPipeline("));
        assert.deepEqual(where(/planCall\(/), ["plan.ts", "tool.ts"]);
    });
});

describe("no private name", () => {
    // The list is never in this repository: it is the one the commit check reads (JIG_SCAN_WORDS, or the file in the
    // person's own configuration). Without it, as in a fork, there is nothing to look for.
    const listed = process.env.JIG_SCAN_WORDS_TEXT ?? readList();
    function readList(): string {
        try {
            return fs.readFileSync(
                process.env.JIG_SCAN_WORDS || path.join(homedir(), ".config", "jig", "scan-words.txt"),
                "utf8",
            );
        } catch {
            return "";
        }
    }
    const words = listed
        .split("\n")
        .map((word) => word.trim().toLowerCase())
        .filter((word) => word.length >= 3);
    // A whole word, so a short name is not found inside an ordinary one.
    const patterns = words.map(
        (word) => new RegExp(`(?<![a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i"),
    );

    test("no file of the connector names a company, one of its systems, or a machine of the author", (t) => {
        if (words.length === 0) {
            t.skip("no private word list on this machine");
            return;
        }
        const found: string[] = [];
        const visit = (folder: string): void => {
            for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
                const full = path.join(folder, entry.name);
                if (entry.name === "node_modules") continue;
                if (entry.isDirectory()) visit(full);
                else {
                    const text = fs.readFileSync(full, "utf8");
                    if (patterns.some((pattern) => pattern.test(text))) found.push(path.relative(connector, full));
                }
            }
        };
        visit(connector);
        assert.deepEqual(found, []);
    });
});
