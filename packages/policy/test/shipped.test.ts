// The shell rules Jig ships: forge writes are refused through the usual ways of writing a command, and reads go on.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { decide, matchShipped, SHIPPED_RULES } from "@clawdbuilder/jig-policy";
import type { DecidedCall, DecideInput, ShippedRule } from "@clawdbuilder/jig-policy";

const WRITES: Record<string, { verbs: string; tool: string }> = {
    "gh pr": {
        verbs: "create close comment edit lock merge ready reopen revert review unlock update-branch",
        tool: "pr",
    },
    "gh release": { verbs: "create delete delete-asset edit upload", tool: "release" },
    "glab mr": {
        verbs: "approve close create delete merge note rebase reopen revoke subscribe todo unsubscribe update",
        tool: "pr",
    },
    "glab release": { verbs: "create delete upload", tool: "release" },
};

const matched = (command: string): string | undefined => matchShipped(command)?.matched;

describe("what is refused", () => {
    for (const [prefix, { verbs, tool }] of Object.entries(WRITES)) {
        test(`every write of ${prefix}, with a pointer to the ${tool} tool`, () => {
            for (const verb of verbs.split(" ")) {
                const hit = matchShipped(`${prefix} ${verb} 12`);
                assert.equal(hit?.matched, `${prefix} ${verb}`);
                assert.equal(hit?.rule.decision, "deny");
                assert.equal(hit?.rule.tool, tool);
                assert.equal(hit?.rule.pointer, `Use Jig's \`${tool}\` tool. It shows the change before it is sent.`);
            }
        });
    }

    const refused: Record<string, string> = {
        "after &&": "cd repo && gh pr create --fill",
        "after ;": "git push; gh pr create",
        "after a pipe": "cat body.md | gh pr comment 3 -F -",
        "after a line break": "git push\ngh pr merge 3",
        "in a substitution": "echo $(gh pr create --fill)",
        "in backquotes": "echo `gh pr close 4`",
        "in a group": "(cd repo; gh release create v1)",
        "across joined lines": "gh pr \\\n  create --fill",
        "inside a joined word": "gh pr cre\\\nate",
        "after a doubled backslash and a break": "echo a\\\\\ngh pr create",
        "with an assignment": "GH_HOST=github.example.com gh pr create",
        "through env": "env -i GH_DEBUG=1 gh pr create",
        "through env -S": 'env -S "gh pr create"',
        "through command": "command gh pr create",
        "through exec": "exec -a name gh pr create",
        "through builtin and time": "builtin command time -p gh pr create",
        "through nice with a number": "nice -n 10 gh pr create",
        "through nohup": "nohup gh pr create",
        "through sudo with a user": "sudo -u builder -E gh pr create",
        "through timeout with a duration": "timeout --signal KILL 30s gh pr create",
        "through xargs": "echo 3 | xargs -n 1 gh pr close",
        "after then": "if true; then gh pr merge 3; fi",
        "after do": "for n in 1 2; do gh pr close $n; done",
        "after a negation": "! gh pr ready 3",
        "by a full path": "/usr/local/bin/gh pr create",
        "as gh.exe": '"/mnt/c/Program Files/GitHub CLI/gh.exe" pr create',
        "with quoted words": "g\"h\" 'pr' cre\\ate",
        "with -R before the verb": "gh pr -R octo/orders-api merge 3",
        "with --repo before the noun": "gh --repo octo/orders-api pr merge 3",
        "with --repo= and other flags": "glab --repo=group/orders-api mr --yes approve 3",
        "through sh -c": "sh -c 'gh pr create'",
        "through bash -lc": 'bash -lc "cd repo && gh pr create"',
        "through zsh with an option first": "zsh -o pipefail -c 'glab release upload v1 file'",
        "through nested shells": `bash -c "sh -c 'dash -c \\"gh pr create\\"'"`,
        "through sudo sh -c": "sudo sh -c 'gh release delete v1'",
    };

    for (const [how, command] of Object.entries(refused)) {
        test(how, () => assert.notEqual(matched(command), undefined, command));
    }
});

describe("what goes on", () => {
    const allowed = [
        "gh pr view 3",
        "gh pr list --state open",
        "gh pr diff 3",
        "gh pr checks 3",
        "gh pr status",
        "gh release view v1",
        "gh release list",
        "gh release download v1",
        "gh repo create orders-api",
        "gh issue create --label bug",
        "glab mr view 3",
        "glab mr list",
        "glab mr diff 3",
        "glab release list",
        "git commit -m 'about gh pr create'",
        "echo gh pr create",
        "grep -r 'gh pr create' docs",
        "gh -R pr view",
        "sh script.sh gh pr create",
        "mygh pr create",
        "",
    ];
    for (const command of allowed) {
        test(command === "" ? "an empty command" : command, () => assert.equal(matched(command), undefined));
    }
});

describe("what asks a person: Jig's own workbench and daemon, and the agents it starts", () => {
    const POINTER =
        "Jig's workbench can approve calls, and its daemon outlives this session and starts agents: a person starts, stops and opens them. For the watches of your own session, use Jig's `jig` tool, action `watches`.";

    const asked: Record<string, string> = {
        "jig serve": "jig serve",
        "jig serve --port 4000": "jig serve",
        "jig daemon start": "jig daemon",
        "jig daemon stop --force": "jig daemon",
        "jig ui --no-open --json": "jig ui",
        "jig ui --print": "jig ui",
        "jig-v2 ui": "jig-v2 ui",
        "jig-v2 daemon restart": "jig-v2 daemon",
        "jig --config-dir /tmp/other serve": "jig serve",
        "jig --config-dir=/tmp/other ui": "jig ui",
        "jig --json daemon status": "jig daemon",
        "/usr/local/bin/jig-v2 serve --daemon-child": "jig-v2 serve",
        "cd repo && jig ui --print": "jig ui",
        "nohup jig serve &": "jig serve",
        "sh -c 'jig-v2 ui --json'": "jig-v2 ui",
        "env JIG_STATE_DIR=/tmp/s jig daemon start": "jig daemon",
        "jig work ABC-12": "jig work",
        "jig work ABC-12 --repo . --prompt 'fix it'": "jig work",
        "jig --config-dir d runs stop 0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e": "jig runs stop",
        "jig runs resume 0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e": "jig runs resume",
        "jig-v2 --json runs stop all": "jig-v2 runs stop",
        "cd repo && jig work orders-api-7": "jig work",
        "jig watches": "jig watches",
        "jig watches list --open --json": "jig watches",
        "jig watches show 0c4f3b8e": "jig watches",
        "jig --config-dir d watches stop 0c4f3b8e": "jig watches",
        "jig-v2 watches resume 0c4f3b8e": "jig-v2 watches",
    };
    for (const [command, words] of Object.entries(asked)) {
        test(command, () => {
            const hit = matchShipped(command);
            assert.equal(hit?.matched, words);
            assert.equal(hit?.rule.decision, "ask");
            assert.equal(hit?.rule.pointer, POINTER);
        });
    }

    const left = [
        "jig status",
        "jig doctor --json",
        "jig lens --days 2",
        "jig help ui",
        "jig ui-tests",
        "jig --config-dir serve status",
        "jig runs list",
        "jig runs",
        "jig --json runs show 0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e",
        "jig help work",
        "jig help watches",
        "jig watchesx",
        "jig workflows",
        "jigsaw serve",
        "echo jig serve",
        "git commit -m 'jig serve'",
    ];
    for (const command of left) test(`not: ${command}`, () => assert.equal(matched(command), undefined, command));

    test("a forge refusal still comes before the question", () => {
        assert.equal(matchShipped("jig ui; gh pr create")?.matched, "gh pr create");
    });

    test("it asks, and a person's rule that names the command lifts it", () => {
        const call: DecidedCall = {
            tool: "Bash",
            opKind: "shell.exec",
            environment: "local",
            environmentKind: "local",
            effect: "write",
            command: "jig ui --print",
            unknown: false,
        };
        const base = { call, rules: [], sessionAllows: new Set<string>(), hasUI: true, shippedRules: SHIPPED_RULES };
        const verdict = decide(base);
        assert.equal(verdict.decision, "ask");
        assert.equal(verdict.shippedHit?.matched, "jig ui");
        assert.equal(decide({ ...base, rules: [{ tool: "bash", decision: "allow" }] }).decision, "ask");
        const named = decide({ ...base, rules: [{ tool: "bash", command: "jig ui *", decision: "allow" }] });
        assert.equal(named.decision, "allow");
    });
});

describe("how a shipped rule joins a decision", () => {
    const call = (command: string, over: Partial<DecidedCall> = {}): DecidedCall => ({
        tool: "Bash",
        opKind: "shell.exec",
        environment: "local",
        environmentKind: "local",
        effect: "write",
        command,
        unknown: false,
        ...over,
    });
    const judged = (command: string, over: Partial<DecideInput> = {}) =>
        decide({
            call: call(command),
            rules: [],
            sessionAllows: new Set(),
            hasUI: true,
            shippedRules: SHIPPED_RULES,
            ...over,
        });

    test("it refuses with the pointer, and does nothing when no rules are given", () => {
        const verdict = judged("gh pr create");
        assert.equal(verdict.decision, "deny");
        assert.equal(verdict.source, "rule");
        assert.equal(verdict.shippedHit?.matched, "gh pr create");
        assert.match(verdict.reason ?? "", /`gh pr create` is refused.*Use Jig's `pr` tool/);
        assert.equal(judged("gh pr create", { shippedRules: undefined }).decision, "allow");
    });

    test("a rule that names no command does not lift it; one that names the command does", () => {
        for (const rule of [{ tool: "bash" }, { tool: "*" }, { tool: "bash", command: "*" }]) {
            assert.equal(judged("gh pr create", { rules: [{ ...rule, decision: "allow" }] }).decision, "deny");
        }
        const named = judged("gh pr create --fill", {
            rules: [{ tool: "bash", command: "gh pr create *", decision: "allow" }],
        });
        assert.equal(named.decision, "allow");
        assert.equal(named.shippedHit, undefined);
    });

    test("it only tightens: a question never lowers a refusal, and nothing is allowed by one", () => {
        const [first] = SHIPPED_RULES;
        const asks: ShippedRule[] = [{ ...(first as ShippedRule), decision: "ask" }];
        assert.equal(judged("gh pr create", { shippedRules: asks }).decision, "ask");
        const denied = judged("gh pr create", { shippedRules: asks, rules: [{ tool: "bash", decision: "deny" }] });
        assert.equal(denied.decision, "deny");
        assert.equal(denied.shippedHit, undefined);
        const allowing = [{ ...(first as ShippedRule), decision: "allow" as "ask" }];
        const asked = judged("gh pr create", { shippedRules: allowing, rules: [{ tool: "bash", decision: "ask" }] });
        assert.equal(asked.decision, "ask");
    });

    test("with several matches a refusal comes before a question", () => {
        const rules: ShippedRule[] = [
            { program: "tool-a", sequences: [["go"]], decision: "ask", tool: "a", pointer: "a" },
            { program: "tool-b", sequences: [["go"]], decision: "deny", tool: "b", pointer: "b" },
        ];
        assert.equal(matchShipped("tool-a go; tool-b go", rules)?.matched, "tool-b go");
    });
});
