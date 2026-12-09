// What the code of the connector is allowed to contain. The model supplies a call; jig.json supplies every host and every
// credential; Jig is reached only through what it hands in; a request leaves from one place, after the checks; and files
// are written in one folder. These tests read the sources, because a call cannot show that a path does not exist.
import assert from "node:assert/strict";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const connector = path.join(here, "..");
const src = path.join(connector, "src");

/** Every .ts file under src, as a path from src with forward slashes. */
function filesUnder(folder: string, prefix = ""): string[] {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) return filesUnder(path.join(folder, entry.name), rel);
        return entry.name.endsWith(".ts") ? [rel] : [];
    });
}
const files = filesUnder(src);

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
    sources
        .filter(({ text }) => pattern.test(raw ? text : codeOf(text)))
        .map(({ file }) => file)
        .sort();

/** Every module a file imports, by value or by type. */
const importsOf = (text: string): string[] =>
    [...text.matchAll(/^(?:import|export)\b[^;]*?from "([^"]+)";/gms)].map((match) => match[1] as string);

describe("what the connector reaches", () => {
    test("its own files, Jig's protocol, runtime and policy, a few node modules, and yaml: no agent, no schema library", () => {
        const allowed =
            /^(?:\.{1,2}\/[a-z0-9/-]+\.ts|node:(?:crypto|dns\/promises|fs|http|path|url)|yaml|@clawdbuilder\/jig-(?:protocol|runtime|policy))$/;
        for (const { file, text } of sources) {
            for (const name of importsOf(text)) assert.match(name, allowed, `${file} imports ${name}`);
        }
        assert.deepEqual(where(/from "yaml"/, true), ["sources/yaml.ts"]);
        assert.deepEqual(where(/from "node:dns\/promises"/, true), ["engine/dns.ts"]);
        // node:http for the names of the status codes only: the connector opens no connection itself.
        assert.deepEqual(where(/from "node:http"/, true), ["engine/render.ts"]);
        assert.match(read("engine/render.ts"), /^import \{ STATUS_CODES \} from "node:http";$/m);
        assert.deepEqual(where(/\bglobalThis\b|Symbol\.for\(/), []);
        assert.deepEqual(where(/\bapi = given\b/), ["connector.ts"]);
    });

    test("nothing reads the environment, the home folder, or the network but through Jig", () => {
        assert.deepEqual(where(/process\.env\b|\bhomedir\(|\bos\.homedir\b/), []);
        assert.deepEqual(where(/\bfetch\(|new WebSocket|\bnet\.connect|\btls\.connect/), []);
        assert.deepEqual(where(/child_process|\bspawn\(|\bexecFile|\bexecSync\(|\beval\(|new Function\(/), []);
    });

    test("a request leaves from one place, wire.ts, after its address and what its name points at are checked", () => {
        assert.deepEqual(where(/\bhttp\.request\(/), ["engine/wire.ts"]);
        const wire = codeOf(read("engine/wire.ts"));
        const written = wire.indexOf("addressProblem(wire.url");
        const looked = wire.indexOf("lookupProblem(wire.url");
        assert.ok(written > 0 && looked > written && wire.indexOf("jig.http.request(") > looked);
        assert.deepEqual(where(/\blookup\(/), ["engine/dns.ts"]);
    });

    test("a secret is resolved in one file, for the request it goes in", () => {
        assert.deepEqual(where(/secrets\.resolve\(/), ["engine/http.ts"]);
    });

    test("files are written in Jig's state folder only, by two files", () => {
        const writes =
            /\b(?:writeFileSync|appendFileSync|mkdirSync|renameSync|rmSync|unlinkSync|chmodSync|createWriteStream|copyFileSync|replacePrivateFile)\(/;
        assert.deepEqual(where(writes), ["sources/postman-cloud.ts", "state.ts"]);
        assert.match(read("sources/postman-cloud.ts"), /replacePrivateFile\(path\.join\(directory, /);
    });
});

describe("what was decided is what is sent", () => {
    test("a run checks the classification's pin, then the approved preview, then sends", () => {
        const tool = codeOf(read("tool.ts"));
        const pin = tool.indexOf("checkPin(input, prepared);");
        const guarded = tool.indexOf("guard(seen, first.label, first.fingerprint);");
        const sent = tool.indexOf("http.send(first, signal)");
        assert.ok(pin > 0 && guarded > pin && sent > guarded, [pin, guarded, sent].join(", "));
        const folder = tool.indexOf("runFolder(");
        assert.ok(tool.lastIndexOf("guard(seen, ", folder) > pin, "a folder is guarded before it runs");
        assert.equal([...tool.matchAll(/http\.send\(/g)].length, 1);
    });

    test("a refresh runs only with the approved preview, whose fingerprint still matches", () => {
        const tool = codeOf(read("tool.ts"));
        const guarded = tool.indexOf("guard(seen, ");
        assert.ok(guarded > 0 && guarded < tool.indexOf("refreshCollections("));
    });

    test("requests are sent from the tool, a folder's run and the Postman API only", () => {
        assert.deepEqual(where(/\.send\(/), ["folder.ts", "sources/postman-api.ts", "tool.ts"]);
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
