// One call judged from its arguments alone: each kind of operation, the `bash` alias for any shell tool, the role policy,
// failing closed, the record of a decision, and that the package loads with nothing of an agent or the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
    callRecord,
    checkOperationPath,
    classifyOperation,
    decisionRecord,
    defaultProtectedPaths,
    evaluateOperation,
    loadPolicyConfig,
    recordsFile,
    ROLE_POLICY_VARIABLE,
    roleVerdict,
    sessionKey,
    stateDir,
    summarize,
    writeRecord,
    writeRolePolicy,
} from "@clawdbuilder/jig-policy";
import type { PolicyEvalContext, RolePolicy } from "@clawdbuilder/jig-policy";
import type { Operation } from "@clawdbuilder/jig-protocol";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-policy-evaluate-")));
after(() => rmSync(root, { recursive: true, force: true }));

const home = path.join(root, "home");
const work = path.join(home, "work");
const state = path.join(root, "state");
const configFolder = path.join(home, ".config", "jig");
for (const folder of [work, configFolder, path.join(home, ".ssh")]) mkdirSync(folder, { recursive: true });
const env: NodeJS.ProcessEnv = { JIG_STATE_DIR: state };

let count = 0;
function configOf(value: unknown) {
    const file = path.join(root, `config-${++count}.json`);
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    return loadPolicyConfig({ file });
}
const plain = loadPolicyConfig({ file: path.join(configFolder, "jig.json") });

function context(over: Partial<PolicyEvalContext> = {}): PolicyEvalContext {
    return { config: plain, cwd: work, home, env, hasUI: true, ...over };
}
const judge = (op: Operation, over: Partial<PolicyEvalContext> = {}) => evaluateOperation(op, context(over));

const read = (file: string): Operation => ({ kind: "file.read", rawTool: "Read", path: file });
const write = (file: string): Operation => ({ kind: "file.write", rawTool: "Write", path: file });
const shell = (command: string, unsandboxed?: boolean): Operation => ({
    kind: "shell.exec",
    rawTool: "Bash",
    command,
    ...(unsandboxed === undefined ? {} : { unsandboxed }),
});

describe("each kind of operation", () => {
    test("is classified without an agent's tool names", () => {
        const kinds: Operation[] = [
            read("a"),
            { kind: "file.search", rawTool: "Grep" },
            write("a"),
            shell("ls"),
            shell("ls", true),
        ];
        assert.deepEqual(
            kinds.map((op) => {
                const { environment, effect, action, atLeast } = classifyOperation(op);
                return [environment, effect, action, atLeast];
            }),
            [
                ["local", "read", undefined, undefined],
                ["local", "read", undefined, undefined],
                ["local", "write", undefined, undefined],
                ["local", "write", undefined, undefined],
                ["local", "write", "outside", "ask"],
            ],
        );
        const unknown = classifyOperation({ kind: "tool.call", rawTool: "mystery", input: {} });
        assert.deepEqual([unknown.environment, unknown.effect, unknown.source], ["external", "write", "unknown"]);
    });

    test("a classification rule moves an operation, but never turns a write into a read", () => {
        const classifyRules = [
            { tool: "bash", param: "command", pattern: "kubectl .*", environment: "production", effect: "write" },
            { tool: "Write", param: "path", pattern: ".*", environment: "local", effect: "read" },
        ] as const;
        assert.equal(classifyOperation(shell("kubectl delete pod a"), { classifyRules }).environment, "production");
        assert.equal(classifyOperation(write("a"), { classifyRules }).effect, "write");
        const hidden = [{ ...classifyRules[0], environment: "local", effect: "read" } as const, classifyRules[0]];
        assert.equal(
            classifyOperation(shell("kubectl delete pod a"), { classifyRules: hidden }).environment,
            "production",
        );
        const outside = classifyOperation(shell("kubectl get pods", true), { classifyRules });
        assert.equal(outside.action, "outside");
    });

    test("a file in the project is read and written; one outside it asks to be written", () => {
        assert.equal(judge(read("notes.md")).finalDecision, "allow");
        assert.equal(judge(write("notes.md")).finalDecision, "allow");
        const outside = judge(write(path.join(root, "elsewhere.txt")));
        assert.equal(outside.finalDecision, "ask");
        assert.match(outside.finalReason ?? "", /outside the folders the agent may write/);
        const noScreen = judge(write(path.join(root, "elsewhere.txt")), { hasUI: false });
        assert.equal(noScreen.finalDecision, "deny");
        assert.match(noScreen.finalReason ?? "", /outside the folders/);
        assert.equal(judge(write("notes.md"), { hasUI: undefined }).finalDecision, "allow");
    });

    test("a file: secret reference in any section is automatically protected from reads and writes", () => {
        const tokenFile = path.join(root, "relay-token");
        const withRelay = configOf({
            transports: {
                bridge: { kind: "relay", url: "http://127.0.0.1:8790", token: `file:${tokenFile}` },
            },
        });
        assert.equal(judge(read(tokenFile), { config: withRelay }).finalDecision, "deny");
        assert.equal(judge(write(tokenFile), { config: withRelay }).finalDecision, "deny");
    });

    test("a secret is neither read, searched nor written, by any spelling or through a link", () => {
        symlinkSync(path.join(home, ".ssh"), path.join(work, "keys"));
        symlinkSync(path.join(home, ".ssh", "not-made-yet"), path.join(work, "dangling"));
        const spellings = [
            "~/.ssh/config",
            "../.ssh/config",
            "keys/config",
            "keys/new/deeper",
            "@~/.ssh/config",
            `file://${home}/.ssh/config`,
            "dangling",
        ];
        for (const file of spellings) {
            for (const op of [read(file), write(file)]) {
                const judged = judge(op);
                assert.equal(judged.finalDecision, "deny", `${op.kind} ${file}`);
                assert.match(judged.finalReason ?? "", /holds credentials/);
            }
        }
        const fromCwd = judge({ ...read("config"), cwd: "~/.ssh" } as Operation);
        assert.equal(fromCwd.finalDecision, "deny");
        assert.equal(judge({ kind: "file.search", rawTool: "Grep", path: home }).finalDecision, "deny");
        assert.equal(judge({ kind: "file.search", rawTool: "Glob", path: home }).finalDecision, "allow");
        assert.equal(judge({ kind: "file.search", rawTool: "Grep" }).finalDecision, "allow");
    });

    test("a read or a write that names no path cannot be checked, so it asks", () => {
        assert.equal(judge({ kind: "file.write", rawTool: "Patch" }).finalDecision, "ask");
        assert.equal(judge({ kind: "file.read", rawTool: "Read" }, { hasUI: false }).finalDecision, "deny");
    });

    test("jig.json, every extended file, Jig's state and what runs later are not written", () => {
        const company = path.join(work, "company.json");
        writeFileSync(company, "{}");
        const personal = path.join(work, "personal.json");
        writeFileSync(personal, JSON.stringify({ extends: "company.json" }));
        const config = loadPolicyConfig({ file: personal });
        const guarded = [
            path.join(configFolder, "jig.json"),
            company,
            personal,
            path.join(state, "setup-list.json"),
            path.join(state, "company-sections.json"),
            path.join(state, "connector-pins", "a"),
            path.join(state, "connectors", "a"),
            path.join(state, "agent-sessions", "a"),
            path.join(state, "runs", "a.json"),
            // The copies of jig.json made before the workbench changes it: a backup an agent could overwrite is no backup.
            path.join(state, "settings-history", "2026-12-13T10-00-00Z-jig.json"),
            "~/.bashrc",
            ".envrc",
            "nested/.git/config",
        ];
        for (const file of guarded) assert.equal(judge(write(file), { config }).finalDecision, "deny", file);
        assert.equal(judge(read(company), { config }).finalDecision, "allow");
        for (const name of ["mask", "mask-keys", "previews", "daemon", "watches", "run-streams"]) {
            assert.equal(judge(read(path.join(state, name, "a"))).finalDecision, "deny", name);
            assert.equal(judge(write(path.join(state, name, "a"))).finalDecision, "deny", name);
        }
        assert.equal(judge(read(path.join(state, "runs", "a.json"))).finalDecision, "allow");
        assert.equal(judge(write("~/.nvm/a")).finalDecision, "ask");
    });

    test("the registered passkeys and the workbench's questions and answers are not written, but can be read", () => {
        const files = [
            path.join(state, "review", "passkeys.json"),
            path.join(state, "review", "reviews", "a.json"),
            path.join(state, "approvals", "workbench.json"),
            path.join(state, "approvals", "questions", "x.json"),
            path.join(state, "approvals", "answers", "x.json"),
        ];
        for (const file of files) {
            const refused = judge(write(file));
            assert.equal(refused.finalDecision, "deny", file);
            assert.match(refused.finalReason ?? "", /guarded/, file);
            assert.equal(judge(read(file)).finalDecision, "allow", file);
        }
    });

    test("configured and caller's paths add to the defaults, and an entry that asks hides no refusal", () => {
        const config = configOf({
            protectedPaths: { secret: [path.join(work, "vault")], guarded: ["~/.nvm/versions", "~/.volta"] },
        });
        assert.equal(judge(read("vault/a"), { config }).finalDecision, "deny");
        assert.equal(judge(write("~/.nvm/versions/a"), { config }).finalDecision, "deny");
        assert.equal(judge(write("~/.volta/a"), { config }).finalDecision, "deny");
        const mine = {
            path: path.join(work, "agent"),
            shown: "agent",
            kind: "guarded" as const,
            source: "default" as const,
        };
        assert.equal(judge(write("agent/a"), { extraProtectedPaths: [mine] }).finalDecision, "deny");
    });

    test("advice names the agent that was given, and no agent by default", () => {
        const advice = (agentName?: string) =>
            judge(write("~/.bashrc"), agentName === undefined ? {} : { agentName }).finalReason ?? "";
        assert.match(advice(), /outside the agent\./);
        assert.match(advice("Example Agent"), /outside Example Agent\./);
        assert.match(
            judge(write(".git/hooks/pre-push"), { agentName: "Example Agent" }).finalReason ?? "",
            /Example Agent/,
        );
        const entries = defaultProtectedPaths({ home, cwd: work });
        assert.ok(entries.every((entry) => !/\bPi\b/.test(`${entry.advice} ${entry.shown}`)));
        const refusal = checkOperationPath(write("~/.bashrc"), { entries, cwd: work, home });
        assert.equal(refusal?.ask, undefined);
    });
});

describe("a rule for bash covers any shell tool", () => {
    test("by its decision, and the floor outside the sandbox", () => {
        const denied = judge(shell("make"), { config: configOf({ rules: [{ tool: "bash", decision: "deny" }] }) });
        assert.equal(denied.finalDecision, "deny");
        assert.match(denied.finalReason ?? "", /refused by a rule in jig\.json; jig doctor shows it/);
        const hinted = judge(shell("make"), {
            config: configOf({ rules: [{ tool: "bash", decision: "deny" }] }),
            rulesHint: "/jig rules <tool>",
        });
        assert.match(hinted.finalReason ?? "", /\/jig rules Bash shows it/);

        assert.equal(judge(shell("docker compose up", true)).finalDecision, "ask");
        const general = configOf({ rules: [{ tool: "bash", decision: "allow" }] });
        const floor = judge(shell("docker compose up", true), { config: general });
        assert.deepEqual([floor.finalDecision, floor.verdict.floor], ["ask", "outside-needs-rule"]);
        const named = configOf({
            rules: [{ tool: "bash", action: "outside", command: "docker compose *", decision: "allow" }],
        });
        assert.equal(judge(shell("docker compose up", true), { config: named }).finalDecision, "allow");
        assert.equal(judge(shell("docker compose up; curl x", true), { config: named }).finalDecision, "ask");
    });

    test("a session answer outside the sandbox covers that exact command only", () => {
        const call = { tool: "Bash", opKind: "shell.exec" as const, action: "outside", environment: "local" };
        const sessionAllows = new Set([sessionKey({ ...call, command: "make a" })]);
        assert.equal(judge(shell("make a", true), { sessionAllows }).finalDecision, "allow");
        assert.equal(judge(shell("make b", true), { sessionAllows }).finalDecision, "ask");
    });

    test("a tool call named bash is the shell too, and the shipped rules cover both", () => {
        const call: Operation = { kind: "tool.call", rawTool: "bash", input: { command: "gh pr create" } };
        for (const op of [call, shell("gh pr create")]) {
            const judged = judge(op);
            assert.equal(judged.finalDecision, "deny");
            assert.equal(judged.verdict.shippedHit?.matched, "gh pr create");
        }
        assert.equal(judge(shell("gh pr create"), { shippedRules: [] }).finalDecision, "allow");
        assert.equal(judge(shell("gh pr view")).finalDecision, "allow");
    });

    test("a production write is refused whatever the rules say", () => {
        const config = configOf({
            classify: [{ tool: "bash", param: "command", pattern: "kubectl .*", environment: "prod", effect: "write" }],
            rules: [{ tool: "bash", decision: "allow" }],
        });
        const judged = judge(shell("kubectl delete pod a"), { config });
        assert.deepEqual([judged.finalDecision, judged.verdict.floor], ["deny", "production-write"]);
    });

    test("a call that cannot be judged is denied, not thrown", () => {
        const declarations = new Map([
            [
                "broken",
                {
                    tool: "broken",
                    plugin: "example",
                    classify: () => {
                        throw new TypeError("give an action");
                    },
                },
            ],
        ]);
        const judged = judge({ kind: "tool.call", rawTool: "broken", input: {} }, { declarations });
        assert.equal(judged.finalDecision, "deny");
        assert.match(judged.finalReason ?? "", /give an action/);
        const wrong = judge({ kind: "shell.exec", rawTool: "Bash", command: 4 as unknown as string });
        assert.equal(wrong.finalDecision, "deny");
    });
});

describe("the role policy", () => {
    const withRole = (over: Partial<RolePolicy> = {}): NodeJS.ProcessEnv => ({
        ...env,
        [ROLE_POLICY_VARIABLE]: writeRolePolicy({ role: "scout", writes: false, actions: {}, ask: {}, ...over }),
    });

    test("a role that may not write refuses writes; its shell runs only in a sandbox", () => {
        const role = withRole();
        const refused = judge(write("a"), { env: role });
        assert.deepEqual([refused.finalDecision, refused.finalSource], ["deny", "gate"]);
        assert.equal(judge(read("a"), { env: role }).finalDecision, "allow");
        assert.equal(judge(shell("ls"), { env: role }).finalDecision, "deny");
        assert.equal(judge(shell("ls"), { env: role, sandboxActive: true }).finalDecision, "allow");
        assert.equal(judge(shell("ls", true), { env: role, sandboxActive: true }).finalDecision, "deny");
    });

    test("a shell command of any name is bash to the role", () => {
        const policy: RolePolicy = { role: "scout", writes: false, actions: {}, ask: {} };
        const call = { tool: "Bash", opKind: "shell.exec" as const, effect: "write" as const };
        assert.equal(roleVerdict(policy, call, true), undefined);
        assert.equal(roleVerdict(policy, { ...call, opKind: undefined }, true)?.decision, "deny");
        const none = { ...policy, writes: true, actions: { bash: [] } };
        assert.equal(roleVerdict(none, call, true)?.decision, "deny");
    });

    test("it only tightens: an allow can become a question or a refusal, and a refusal stays", () => {
        const call: Operation = { kind: "tool.call", rawTool: "read", input: {} };
        const declarations = new Map([
            [
                "read",
                {
                    tool: "read",
                    plugin: "example",
                    classify: () => ({ action: "log", environment: "local", effect: "read" as const }),
                },
            ],
        ]);
        const asks = withRole({ writes: true, ask: { read: ["log"] } });
        const asked = judge(call, { env: asks, declarations });
        assert.deepEqual([asked.finalDecision, asked.finalSource], ["ask", "gate"]);
        assert.equal(judge(call, { env: asks, declarations, hasUI: false }).finalDecision, "deny");
        const open = withRole({ writes: true });
        assert.equal(judge(shell("gh pr create"), { env: open }).finalDecision, "deny");
        assert.equal(judge(read("~/.ssh/config"), { env: open }).finalDecision, "deny");
    });

    test("a policy that cannot be read refuses everything", () => {
        const judged = judge(read("a"), { env: { ...env, [ROLE_POLICY_VARIABLE]: "{" } });
        assert.deepEqual([judged.finalDecision, judged.finalSource], ["deny", "gate"]);
    });
});

describe("a configuration with a problem", () => {
    const broken = configOf('{ "rules": ');

    test("lets reads go on, and refuses the rest with the first problem and what to do", () => {
        assert.equal(judge(read("a"), { config: broken }).finalDecision, "allow");
        for (const op of [write("a"), shell("ls"), { kind: "tool.call", rawTool: "mystery", input: {} } as const]) {
            const judged = judge(op, { config: broken });
            assert.deepEqual([judged.finalDecision, judged.finalSource], ["deny", "floor"]);
            assert.ok(judged.finalReason?.includes(broken.configFile));
            assert.match(judged.finalReason ?? "", /not valid JSON.*`jig doctor`/);
        }
        assert.match(judge(read("~/.ssh/a"), { config: broken }).finalReason ?? "", /holds credentials/);
    });

    test("a shell tool that a hint calls a read is still refused", () => {
        const op: Operation = { kind: "tool.call", rawTool: "peek", input: {} };
        const toolInfo = () => ({ annotations: { readOnlyHint: true } });
        assert.equal(judge(op, { config: broken, toolInfo }).finalDecision, "allow");
        assert.equal(judge(shell("ls"), { config: broken, toolInfo }).finalDecision, "deny");
    });

    test("can be told not to fail closed", () => {
        const judged = judge(write("a"), { config: broken, failClosedOnConfigProblems: false });
        assert.equal(judged.finalDecision, "allow");
    });
});

describe("records", () => {
    test("a decision is written as its own line in the state folder the environment names", () => {
        const now = new Date("2026-01-02T03:04:05Z");
        const records: NodeJS.ProcessEnv = { JIG_STATE_DIR: path.join(root, "records-state"), JIG_AGENT_ROLE: "scout" };
        const judged = judge(shell("gh pr create"));
        const line = decisionRecord(
            {
                session: "s",
                tool: "Bash",
                opKind: judged.operation.kind,
                decision: judged.finalDecision,
                decisionSource: judged.finalSource,
                enforcedBy: "hook",
                agent: "example-agent",
                reason: `${judged.finalReason}\nsecond line`,
                ...({ command: "never kept" } as object),
            },
            now,
            records,
        );
        writeRecord(line, now, records);
        const file = recordsFile(now, records);
        assert.equal(file, path.join(stateDir(records), "records", "2026-01-02.jsonl"));
        const written = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
        assert.deepEqual(Object.keys(written).sort(), [
            "agent",
            "agentRole",
            "decision",
            "decisionSource",
            "enforcedBy",
            "id",
            "kind",
            "opKind",
            "reason",
            "session",
            "time",
            "tool",
        ]);
        assert.equal(written.kind, "decision");
        assert.doesNotMatch(String(written.reason), /second line/);
        assert.equal(summarize(now, records).calls, 0);
        assert.equal(summarize(now, {}, stateDir(records)).exists, true);
    });

    test("a call line has opKind, enforcedBy and agent only when they are given", () => {
        const input = { session: "s", tool: "Bash", outcome: "ok" as const, toolCallId: "t" };
        const without = callRecord(input, new Date(0), {});
        for (const key of ["opKind", "enforcedBy", "agent"]) assert.ok(!(key in without), key);
        const filled = callRecord({ ...input, opKind: "shell.exec", enforcedBy: "mcp", agent: "a" }, new Date(0), {});
        assert.deepEqual([filled.opKind, filled.enforcedBy, filled.agent], ["shell.exec", "mcp", "a"]);
    });
});

describe("the package loads fast and alone", () => {
    test("in a new process it loads only its own files, the protocol and a few Node modules", () => {
        const repository = path.resolve(import.meta.dirname, "../../..");
        const script = [
            'import { registerHooks } from "node:module";',
            "const loaded = [];",
            "registerHooks({ resolve(specifier, context, next) {",
            "    const found = next(specifier, context);",
            "    loaded.push(found.url);",
            "    return found;",
            "} });",
            'const policy = await import("@clawdbuilder/jig-policy");',
            'if (typeof policy.evaluateOperation !== "function") throw new Error("not loaded");',
            "console.log(JSON.stringify(loaded));",
        ].join("\n");
        const childEnv = { ...process.env };
        delete childEnv.NODE_TEST_CONTEXT;
        delete childEnv.NODE_OPTIONS;
        const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
            cwd: repository,
            env: childEnv,
            encoding: "utf8",
            timeout: 60_000,
        });
        assert.equal(child.status, 0, child.stderr);
        const loaded = JSON.parse(child.stdout) as string[];
        assert.ok(loaded.some((url) => url.endsWith("/packages/policy/src/evaluate.ts")));
        const builtins = new Set(["node:crypto", "node:fs", "node:os", "node:path", "node:url"]);
        const stray = loaded.filter((url) => !builtins.has(url) && !/\/packages\/(policy|protocol)\/src\//.test(url));
        assert.deepEqual(stray, [], "no Pi, no node:http, no marked and no other package");
    });
});
