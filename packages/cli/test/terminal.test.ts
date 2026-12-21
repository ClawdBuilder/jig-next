// Human output is a view of the same data, including with redirected stdout and an interactive stderr.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { turnRecord, writeRecord } from "@clawdbuilder/jig-policy";
import { createIo } from "../src/context.ts";
import { field, literal, say, table, warn } from "../src/output.ts";
import { runCli } from "../src/run.ts";
import { displayWidth, wrap } from "../src/terminal.ts";
import { machine, NOW } from "./support.ts";
import type { Machine } from "./support.ts";

function capture(width?: number, color = true) {
    const display = width ? { width, color } : undefined;
    const result = { stdout: "", stderr: "" };
    const io = createIo({
        isTty: false,
        outDisplay: display,
        errDisplay: display,
        stdout: (text) => {
            result.stdout += text;
        },
        stderr: (text) => {
            result.stderr += text;
        },
    });
    return { io, result };
}

async function command(m: Machine, argv: string[], width?: number, color = true) {
    const { io, result } = capture(width, color);
    const code = await runCli(argv, { io, env: m.env, cwd: m.cwd, adapters: m.adapters(null), now: () => NOW });
    return { code, ...result };
}

function fits(text: string, width: number): void {
    for (const line of stripVTControlCharacters(text).split("\n")) {
        assert.ok(displayWidth(line) <= width, `too wide at ${width}: ${line}`);
        assert.equal(line.trimEnd(), line);
    }
}

test("the visible width of a table counts graphemes and keeps numbers right aligned", () => {
    const { io, result } = capture(80, false);
    table(
        io,
        ["Model", "Cost"],
        [
            ["東京", "$1"],
            ["Cafe\u0301", "$120"],
            ["🎨", "$2"],
        ],
        { left: 1 },
    );
    const rows = result.stdout.trimEnd().split("\n");
    assert.equal(rows.length, 4);
    assert.equal(displayWidth("東京"), 4);
    assert.equal(displayWidth("Cafe\u0301"), 4);
    assert.equal(displayWidth("🎨"), 2);
    assert.deepEqual(rows.map(displayWidth), [11, 11, 11, 11]);
});

test("narrow tables keep every field, break long paths and remove terminal controls", () => {
    const { io, result } = capture(40, false);
    table(
        io,
        ["RUN", "STATUS", "REPO"],
        [
            ["abc123", "active", "/a-long-checkout/with-another-folder/nested/東京"],
            ["def456", "failed", "untrusted\x1b[31m\n\u202echeckout"],
        ],
    );
    fits(result.stdout, 40);
    assert.match(result.stdout, /RUN +abc123/);
    assert.match(result.stdout, /STATUS +active/);
    assert.match(result.stdout, /REPO +\/a-long-checkout\//);
    assert.match(result.stdout, /nested\/東京/);
    assert.match(result.stdout, /def456[\s\S]*failed/);
    assert.doesNotMatch(result.stdout, /[\x1b\u202e]/u);
});

test("trusted styles cannot re-enable control sequences from data or leak across lines", () => {
    const { io, result } = capture(40);
    say(io, "Section", "title");
    field(io, "Name", "a\u001b[2J\n\u202etest", 9);
    warn(io, "warning: unreadable file\n\u001b[0m");
    assert.match(result.stdout, /\x1b\[1;36mSection\x1b\[0m\n/);
    assert.equal(stripVTControlCharacters(result.stdout), "Section\nName     a [2J  test\n");
    assert.equal(stripVTControlCharacters(result.stderr), "warning: unreadable file  [0m\n");
    assert.doesNotMatch(result.stdout, /\x1b\[2J/);
});

test("short inline commands stay together and literal lines remain copyable", () => {
    assert.deepEqual(wrap("Check one anyway with `jig doctor --agent <name>`", 30), [
        "Check one anyway with",
        "`jig doctor --agent <name>`",
    ]);
    const { io, result } = capture(40, false);
    const example = "  npm install --global @clawdbuilder/jig@0.1.0";
    literal(io, example);
    assert.equal(result.stdout, `${example}\n`);
});

test("the report, setup and diagnostics fit narrow and wide terminals without changing their meaning", async () => {
    const m = machine();
    const turn = turnRecord(
        {
            session: "example",
            agent: "example",
            model: "東京-example-extended",
            input: 1234,
            output: 9,
            cacheRead: 700,
            cacheWrite: 4,
            cost: 0.25,
            costFrom: "prices",
        },
        NOW,
        {},
    );
    writeRecord(turn, NOW, { JIG_STATE_DIR: m.stateDir });
    for (const width of [40, 60, 80, 120]) {
        for (const argv of [
            ["status"],
            ["doctor"],
            ["usage"],
            ["lens"],
            ["setup", "pi", "--dry-run"],
            ["runs", "list"],
            ["watches", "list"],
            ["daemon", "status"],
        ]) {
            const rich = await command(m, argv, width);
            const plain = await command(m, argv, width, false);
            assert.equal(rich.code, 0, `${argv}: ${rich.stderr}`);
            assert.equal(stripVTControlCharacters(rich.stdout), plain.stdout);
            assert.ok(rich.stdout.includes("\x1b["), argv.join(" "));
            assert.doesNotMatch(plain.stdout, /\x1b/);
            fits(rich.stdout, width);
            if (argv[0] === "usage") {
                assert.match(plain.stdout, /\$0\.25/);
                assert.match(plain.stdout, /1,234/);
            }
        }
    }
});

test("a terminal does not style version output, JSON, JSON lines or OpenTelemetry", async () => {
    const m = machine();
    writeRecord(
        turnRecord(
            {
                session: "s",
                agent: "example",
                model: "m",
                input: 12,
                output: 1,
                cacheRead: 3,
                cacheWrite: 0,
                cost: 0.5,
            },
            NOW,
            {},
        ),
        NOW,
        { JIG_STATE_DIR: m.stateDir },
    );
    for (const args of [
        ["--version"],
        ["--version", "--json"],
        ["status", "--json"],
        ["doctor", "--json"],
        ["setup", "pi", "--dry-run", "--json"],
        ["runs", "list", "--json"],
        ["usage", "--json"],
        ...["json", "jsonl", "otel"].map((format) => ["lens", "--format", format]),
    ]) {
        const plain = await command(m, args);
        const tty = await command(m, args, 40);
        assert.equal(tty.code, 0, args.join(" "));
        assert.equal(tty.stdout, plain.stdout, args.join(" "));
        assert.doesNotMatch(tty.stdout, /\x1b/);
        if (args.length > 1) assert.ok(JSON.parse(tty.stdout));
    }
});

test("a usage error leaves stdout empty and styles only an attached stderr", async () => {
    const m = machine();
    const plain = await command(m, ["stauts"]);
    const tty = await command(m, ["stauts"], 40);
    assert.equal(tty.code, 2);
    assert.equal(tty.stdout, "");
    assert.match(tty.stderr, /\x1b\[1;31mjig:/);
    assert.doesNotMatch(plain.stderr, /\x1b/);
    assert.match(plain.stderr, /Did you mean "status"/);
    fits(tty.stderr, 40);
});
