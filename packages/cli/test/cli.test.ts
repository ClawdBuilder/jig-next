// The command line itself: how it is read, version and help, typos and exit codes, where it looks for settings, and
// that the everyday commands load nothing of Pi, MCP or the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { parseCliArgs } from "../src/args.ts";
import { CLI_VERSION } from "../src/index.ts";
import { printableText } from "../src/output.ts";
import { HEAVY_MODULES, loadedBy } from "./module-audit.ts";
import { machine, run } from "./support.ts";

const REPOSITORY = path.resolve(import.meta.dirname, "../../..");
const MAIN = path.join(REPOSITORY, "packages/cli/src/main.ts");
const COMMANDS = ["doctor", "setup", "status", "lens", "skills", "pin", "ui"];

describe("arguments", () => {
    test("reads flags in both forms, collects lists and keeps the last of a flag given twice", () => {
        const args = parseCliArgs(["--config-dir=/a", "lens", "--days", "3", "--limit=5", "--only-blocked"]);
        assert.equal(args.command, "lens");
        assert.deepEqual(Object.fromEntries(args.flags), {
            "config-dir": "/a",
            days: "3",
            limit: "5",
            "only-blocked": true,
        });
        const lists = parseCliArgs(["skills", "sync", "--source", "a=/x", "--source=b=/y"]);
        assert.deepEqual(lists.flags.get("source"), ["a=/x", "b=/y"]);
        assert.deepEqual(lists.positionals, ["sync"]);
        assert.equal(parseCliArgs(["lens", "--days", "1", "--days", "2"]).flags.get("days"), "2");
        assert.equal(parseCliArgs(["lens", "--session=-odd"]).flags.get("session"), "-odd");
    });

    test("knows -h, -v and -y, and takes what follows -- as it is", () => {
        const args = parseCliArgs(["setup", "-y", "-h", "-v", "--", "--remove"]);
        assert.deepEqual([...args.flags.keys()], ["yes", "help", "version"]);
        assert.deepEqual(args.positionals, ["--remove"]);
    });

    test("refuses what it does not know, and says what was probably meant", () => {
        assert.throws(() => parseCliArgs(["docter"]), /unknown command "docter"\. Did you mean "doctor"\?/);
        assert.throws(() => parseCliArgs(["setup", "--dry-rn"]), /unknown flag "--dry-rn"\. Did you mean "--dry-run"/);
        assert.throws(() => parseCliArgs(["xyzzy"]), /^UsageError: unknown command "xyzzy"$/);
        assert.throws(() => parseCliArgs(["--dry-run", "setup"]), /unknown flag "--dry-run"/);
        assert.throws(() => parseCliArgs(["status", "--yes"]), /unknown flag "--yes"/);
        assert.throws(() => parseCliArgs(["status", "-x"]), /unknown flag "-x"/);
        assert.throws(() => parseCliArgs(["status", "--constructor"]), /unknown flag "--constructor"/);
        assert.throws(() => parseCliArgs(["constructor"]), /unknown command/);
    });

    test("refuses a missing value, a value for a switch and an argument too many", () => {
        assert.throws(() => parseCliArgs(["lens", "--days"]), /--days needs a value/);
        assert.throws(() => parseCliArgs(["lens", "--agent", "--only-blocked"]), /--agent needs a value/);
        assert.throws(() => parseCliArgs(["lens", "--agent="]), /--agent needs a value/);
        assert.throws(() => parseCliArgs(["setup", "--dry-run=false"]), /--dry-run takes no value/);
        assert.throws(() => parseCliArgs(["status", "extra"]), /unexpected argument "extra"/);
        assert.throws(() => parseCliArgs(["pin", "one", "two"]), /unexpected argument "two"/);
    });
});

describe("version and help", () => {
    test("--version is the package's version, as text or JSON", async () => {
        assert.match(CLI_VERSION, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
        for (const argv of [["--version"], ["-v"], ["doctor", "--version"]]) {
            const result = await run(argv);
            assert.deepEqual([result.code, result.stdout], [0, `jig ${CLI_VERSION}\n`]);
        }
        const json = (await run(["--version", "--json"])).json();
        assert.deepEqual(json, { schema: 1, name: "@clawdbuilder/jig-cli", version: CLI_VERSION });
    });

    test("no arguments, --help and help all show the commands", async () => {
        for (const argv of [[], ["--help"], ["-h"], ["help"]]) {
            const result = await run(argv);
            assert.equal(result.code, 0);
            for (const command of COMMANDS) assert.match(result.stdout, new RegExp(`^  ${command}`, "m"));
        }
    });

    test("help <command> and <command> --help show that command's flags", async () => {
        for (const command of COMMANDS) {
            const asked = await run(["help", command]);
            assert.equal(asked.code, 0, command);
            assert.match(asked.stdout, new RegExp(`^Usage: jig-v2 ${command}`));
            assert.equal((await run([command, "--help"])).stdout, asked.stdout);
        }
        assert.match((await run(["help", "skills", "sync"])).stdout, /^Usage: jig-v2 skills sync/);
    });

    test("every flag a command takes is in its help", async () => {
        const { COMMAND_FLAGS } = await import("../src/args.ts");
        for (const [command, flags] of Object.entries(COMMAND_FLAGS)) {
            const { stdout } = await run(["help", command]);
            for (const flag of Object.keys(flags)) assert.ok(stdout.includes(`--${flag}`), `${command} --${flag}`);
        }
    });
});

describe("exit codes", () => {
    test("2 for a command that is not written correctly, with a hint, and nothing on standard output", async () => {
        const m = machine();
        const cases: [string[], RegExp][] = [
            [["docter"], /Did you mean "doctor"/],
            [["help", "stauts"], /Did you mean "status"/],
            [["help", "doctor", "more"], /unexpected argument "more"/],
            [["skills"], /jig-v2 skills sync/],
            [["skills", "synk"], /Did you mean "sync"/],
            [["lens", "--days", "0"], /--days must be a whole number from 1 to 365/],
            [["lens", "--days", "366"], /from 1 to 365/],
            [["lens", "--limit", "2.5"], /--limit must be a whole number/],
            [["lens", "--format", "xml"], /--format must be one of table, json, jsonl, otel/],
            [["lens", "--kind", "other"], /--kind must be one of/],
            [["lens", "--json", "--format", "otel"], /--json does not go with/],
            [["pin", "--check"], /need the name of an upstream/],
            [["pin", "x", "--check", "--accept"], /do not go together/],
        ];
        for (const [argv, message] of cases) {
            const result = await m.run(argv);
            assert.equal(result.code, 2, argv.join(" "));
            assert.match(result.stderr, message);
            assert.match(result.stderr, /Run `jig-v2 help/);
            assert.equal(result.stdout, "");
        }
        assert.deepEqual(m.tree(), []);
    });

    test("1 for something that fails while it runs, as one line and no stack", async () => {
        const m = machine();
        m.put(m.files.list, "not a list");
        const result = await m.run(["setup", "--remove"]);
        assert.equal(result.code, 1);
        assert.match(result.stderr, /^jig: .*is not a setup list Jig can read.*\n$/);
    });
});

describe("where the settings are looked for", () => {
    const configFile = async (m: ReturnType<typeof machine>, argv: string[] = []) =>
        (await m.run(["status", "--json", ...argv])).json().configFile;

    test("--config-dir, then JIG_CONFIG_DIR, then the XDG folder", async () => {
        const m = machine();
        assert.deepEqual(await configFile(m), { path: m.files.jig, exists: false, source: "xdg" });
        m.env.JIG_CONFIG_DIR = path.join(m.root, "named");
        assert.equal((await configFile(m)).path, path.join(m.root, "named", "jig.json"));
        const given = await configFile(m, ["--config-dir", "relative"]);
        assert.deepEqual([given.path, given.source], [path.join(m.cwd, "relative", "jig.json"), "explicit"]);
        assert.equal((await configFile(m, ["--config-dir=~/mine"])).path, path.join(m.home, "mine", "jig.json"));
    });
});

describe("what is printed", () => {
    test("holds no control character that could drive the terminal", () => {
        const hostile = ["a", "\x1b[2J", "b", "\u{202e}", "c", "\r\n", "d", "\x9b"].join("");
        assert.equal(printableText(hostile), "a [2J" + "b c  d ");
    });
});

describe("main.ts", () => {
    const start = (argv: string[]) =>
        spawnSync(process.execPath, [MAIN, ...argv], { encoding: "utf8", timeout: 60_000, env: machine().env });

    test("sets the process's exit code", () => {
        assert.deepEqual([start(["--version"]).status, start(["--version"]).stdout], [0, `jig ${CLI_VERSION}\n`]);
        const typo = start(["stats"]);
        assert.equal(typo.status, 2);
        assert.match(typo.stderr, /Did you mean "status"/);
    });
});

describe("the everyday commands load fast and alone", () => {
    function configured() {
        const m = machine();
        m.settings({
            upstreams: { orders: { command: "orders-mcp", environment: "staging", readTools: ["lookup"] } },
            connectors: { extra: "./not-there.mjs" },
        });
        // No real `claude` is run: the folder alone makes the agent detected.
        const empty = path.join(m.root, "no-programs");
        mkdirSync(empty);
        mkdirSync(m.claudeDir);
        m.env.PATH = empty;
        return m;
    }

    test("--version, --help, doctor, status, lens, setup and pin listing: no Pi, MCP, node:http or marked", () => {
        const m = configured();
        const commands = [
            ["--version"],
            ["--help"],
            ["help", "pin"],
            ["doctor"],
            ["status"],
            ["lens"],
            ["lens", "--format", "otel"],
            ["setup", "claude-code", "--dry-run"],
            ["skills", "sync"],
            ["pin"],
        ];
        const loaded = loadedBy(commands, m.env, m.cwd);
        for (const file of ["doctor", "status", "lens", "setup", "pin"]) {
            assert.ok(
                loaded.some((url) => url.endsWith(`/packages/cli/src/commands/${file}.ts`)),
                file,
            );
        }
        assert.deepEqual(
            loaded.filter((url) => HEAVY_MODULES.test(url)),
            [],
        );
        // The workbench is loaded by `jig ui` alone.
        assert.deepEqual(
            loaded.filter((url) => url.includes("/packages/ui/") || url.includes("@clawdbuilder/jig-ui")),
            [],
        );
    });

    test("and the audit would see them: pin --check loads the gateway, the runtime and MCP", () => {
        const m = configured();
        const loaded = loadedBy([["pin", "orders", "--check"]], m.env, m.cwd);
        for (const part of ["/packages/gateway/", "/packages/runtime/", "@modelcontextprotocol"]) {
            assert.ok(
                loaded.some((url) => url.includes(part)),
                part,
            );
        }
    });
});
