// Git rule templates: what a person writes, the regular expression Jig compiles from it, the sentence it says and the
// examples it makes. The three real-world rules are written here with made-up ticket keys.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    baseProblem,
    explainGitRule,
    gitRuleProblems,
    gitSectionProblems,
    layerSection,
    protectedMatcher,
    protectedProblem,
    readGitRule,
    readGitRules,
    readTicketKeys,
    ruleAllows,
    ruleBreach,
    ruleRefusal,
    ticketSentence,
} from "@clawdbuilder/jig-policy";
import type { GitRule } from "@clawdbuilder/jig-policy";

const KEYS = ["ABC", "XYZ"];
const BRANCH = { formats: ["feature/{ticket}[-{word}]", "INTEG_{ticket}[-{number}]..."] };
const COMMIT = { startsWith: "ticket", forbid: ["Co-authored-by"] };
const TITLE = { startsWith: "ticket" };

function rule(name: "branchName" | "commitMessage" | "prTitle", raw: unknown, keys: readonly string[] = KEYS): GitRule {
    const read = readGitRule(name, raw, keys);
    if (!("rule" in read)) throw new Error(read.errors.join("; "));
    return read.rule;
}
const errors = (name: "branchName" | "commitMessage" | "prTitle", raw: unknown): string[] => {
    const read = readGitRule(name, raw, KEYS);
    return "errors" in read ? read.errors : [];
};

describe("the three rules a team writes, as templates", () => {
    test("a branch name compiles to the regular expression it replaces", () => {
        // `source` writes a slash as \/, which is the same expression.
        assert.equal(
            rule("branchName", BRANCH).regex.source,
            /^(?:feature\/(?:ABC|XYZ)-\d+(?:-[A-Za-z0-9]+)?|INTEG_(?:ABC|XYZ)-\d+(?:-\d+)*)$/.source,
        );
    });

    test("a commit message starts with a ticket and holds no Co-authored-by line", () => {
        assert.equal(
            rule("commitMessage", COMMIT).regex.source,
            "^(?:ABC|XYZ)-\\d+\\b(?![\\s\\S]*(?:[Cc][Oo]-[Aa][Uu][Tt][Hh][Oo][Rr][Ee][Dd]-[Bb][Yy]))",
        );
    });

    test("a pull request title starts with a ticket", () => {
        assert.equal(rule("prTitle", TITLE).regex.source, "^(?:ABC|XYZ)-\\d+\\b");
    });

    test("the branch rule says what it means, with what a ticket is", () => {
        assert.equal(
            rule("branchName", BRANCH).sentence,
            "A branch is feature/<ticket>, optionally followed by -<word>, or INTEG_<ticket> followed by any number of -<number>. A ticket is ABC-123 or XYZ-123.",
        );
    });

    test("the message and title rules say what they mean", () => {
        assert.equal(
            rule("commitMessage", COMMIT).sentence,
            'A commit message starts with a ticket, such as ABC-123 Fix login. It must not contain "Co-authored-by". A ticket is ABC-123 or XYZ-123.',
        );
        assert.equal(
            rule("prTitle", TITLE).sentence,
            "A pull request title starts with a ticket, such as ABC-123 Fix login. A ticket is ABC-123 or XYZ-123.",
        );
        assert.equal(
            rule("commitMessage", { forbid: ["Co-authored-by", "Signed-off-by"] }).sentence,
            'A commit message must not contain "Co-authored-by" or "Signed-off-by".',
        );
    });

    test("names and messages follow the rule as the regular expression did", () => {
        const branch = rule("branchName", BRANCH);
        for (const name of ["feature/ABC-1", "feature/XYZ-42-login", "INTEG_ABC-7", "INTEG_XYZ-7-2-33"]) {
            assert.equal(ruleAllows(branch, name), true, name);
        }
        for (const name of [
            "feature/ABC-1-",
            "feature/DEF-1",
            "feature/abc-1",
            "wip",
            "INTEG_ABC-7-x",
            "xfeature/ABC-1",
            "main",
        ]) {
            assert.equal(ruleAllows(branch, name), false, name);
        }
        const commit = rule("commitMessage", COMMIT);
        assert.equal(ruleAllows(commit, "ABC-123 Fix login"), true);
        assert.equal(ruleAllows(commit, "XYZ-9: Fix login\n\nA longer body."), true);
        assert.equal(ruleAllows(commit, "ABC-1234x"), false);
        assert.equal(ruleAllows(commit, "Fix login"), false);
        assert.equal(ruleAllows(commit, "ABC-1 Fix\n\nco-AUTHORED-by: Sam <s@example.com>"), false);
        assert.equal(ruleAllows(commit, "ABC-1 Fix\n\nThe co-authored-by trailer is not used here."), false);
        assert.equal(ruleAllows(rule("prTitle", TITLE), "XYZ-5 Add retries"), true);
        assert.equal(ruleAllows(rule("prTitle", TITLE), "Add retries"), false);
    });

    test("examples are made from the template, and every one of them does what it says", () => {
        for (const [name, raw] of [
            ["branchName", BRANCH],
            ["commitMessage", COMMIT],
            ["prTitle", TITLE],
        ] as const) {
            const one = rule(name, raw);
            assert.ok(one.examples.pass.length >= 2 && one.examples.pass.length <= 3, name);
            assert.ok(one.examples.fail.length >= 1 && one.examples.fail.length <= 2, name);
            for (const text of one.examples.pass) assert.equal(ruleAllows(one, text), true, text);
            for (const text of one.examples.fail) assert.equal(ruleAllows(one, text), false, text);
        }
        assert.deepEqual(rule("branchName", BRANCH).examples, {
            pass: ["feature/ABC-123", "feature/ABC-123-login", "INTEG_XYZ-45-14-7"],
            fail: ["feature/login", "wip"],
        });
        assert.deepEqual(rule("prTitle", TITLE).examples, {
            pass: ["ABC-123 Fix login", "XYZ-45 Add retry to uploads"],
            fail: ["Fix login"],
        });
        assert.deepEqual(rule("commitMessage", COMMIT).examples.fail, [
            "Fix login",
            "ABC-123 Fix login\n\nCo-authored-by: Sam",
        ]);
    });
});

describe("what a template may hold", () => {
    test("a ticket is any capital-letter key when no keys are set", () => {
        const one = rule("prTitle", TITLE, []);
        assert.equal(one.regex.source, "^[A-Z][A-Z0-9_]*-\\d+\\b");
        assert.equal(ruleAllows(one, "PROJ-12 Fix"), true);
        assert.equal(ruleAllows(one, "proj-12 Fix"), false);
        assert.match(one.sentence, /A ticket is a project key in capital letters/);
    });

    test("one key is used as written, and many are listed in the sentence", () => {
        assert.equal(rule("prTitle", TITLE, ["ABC"]).regex.source, "^ABC-\\d+\\b");
        assert.equal(ticketSentence(["ABC"]), "A ticket is ABC-123.");
        assert.equal(ticketSentence(["A", "B", "C", "D", "E"]), "A ticket is A-123, B-123, C-123 (and 2 more keys).");
    });

    test("text is the text itself: dots and slashes are not patterns", () => {
        const one = rule("branchName", { formats: ["release/{number}.x"] });
        assert.equal(ruleAllows(one, "release/12.x"), true);
        assert.equal(ruleAllows(one, "release/12yx"), false);
    });

    test("an optional part that repeats is read by the separator, and cannot make a pattern that backtracks without end", () => {
        const one = rule("branchName", { formats: ["fix/{word}[-{word}]..."] });
        assert.equal(ruleAllows(one, "fix/a-b-c"), true);
        const started = Date.now();
        assert.equal(ruleAllows(one, `fix/${"a-".repeat(120)}!`), false);
        assert.ok(Date.now() - started < 1000);
    });

    for (const [format, words] of [
        ["", /is empty/],
        ["feature/{tikcet}", /{tikcet}, which is not a placeholder/],
        ["feature/{ticket", /{ with no }/],
        ["feature/ticket}", /} with no {/],
        ["feature/[{ticket}", /\[ with no \]/],
        ["feature/{ticket}]", /\] with no \[/],
        ["feature/[]{ticket}", /empty \[ \]/],
        ["feature/[[-{word}]]", /inside a \[ \]/],
        ["feature/ {ticket}", /has a space/],
        ["feature/{ticket}...", /does not follow a \]/],
        ["feature/{ticket}[{word}]...", /starts with - _ \. or \//],
        ["feature/{ticket}[-{words}]...", /holds only {number} and {word}/],
        ["[feature/]", /no fixed part/],
        ["feature/{ticket}?", /"\?", which a branch name does not use/],
        ["x".repeat(201), /longer than 200/],
    ] as const) {
        test(`the format "${format.slice(0, 30)}" is refused with its key and a reason`, () => {
            const found = errors("branchName", { formats: ["feature/{ticket}", format] });
            assert.equal(found.length, 1);
            assert.match(found[0] ?? "", /^git\.branchName\.formats\[1\]: "/);
            assert.match(found[0] ?? "", words);
        });
    }

    test("a rule with the wrong shape says what is allowed", () => {
        assert.match(
            errors("branchName", { format: ["x"] })[0] ?? "",
            /git\.branchName\.format: unknown field\. Did you mean "formats"\?/,
        );
        assert.match(errors("branchName", { formats: "feature/{ticket}" })[0] ?? "", /must be a list of formats/);
        assert.match(errors("branchName", { formats: [] })[0] ?? "", /must be a list of formats/);
        assert.match(
            errors("branchName", { formats: Array.from({ length: 11 }, () => "a/{ticket}") })[0] ?? "",
            /more than 10/,
        );
        assert.match(errors("commitMessage", {})[0] ?? "", /says nothing: set "startsWith" or "forbid"/);
        assert.match(
            errors("commitMessage", { startsWith: "word" })[0] ?? "",
            /git\.commitMessage\.startsWith must be "ticket"/,
        );
        assert.match(errors("commitMessage", { forbid: [] })[0] ?? "", /git\.commitMessage\.forbid must be a list/);
        assert.match(errors("commitMessage", { forbid: ["a\nb"] })[0] ?? "", /control character/);
        assert.match(errors("prTitle", { forbid: ["x"] })[0] ?? "", /git\.prTitle\.forbid: unknown field/);
        assert.match(errors("prTitle", 5)[0] ?? "", /must be a template such as .*startsWith.*or a regular expression/);
        assert.match(errors("prTitle", ["x"])[0] ?? "", /must be a template/);
    });
});

describe("ticket keys", () => {
    test("unset is no keys, and a list of keys is read as it is", () => {
        assert.deepEqual(readTicketKeys(undefined), { keys: [] });
        assert.deepEqual(readTicketKeys(["ABC", "XYZ2", "A_B"]), { keys: ["ABC", "XYZ2", "A_B"] });
    });

    test("a key that is not one, an empty list and a repeat are refused by name", () => {
        assert.match(
            (readTicketKeys(["abc"]) as { error: string }).error,
            /git\.ticketKeys: "abc" is not a ticket key/,
        );
        assert.match((readTicketKeys(["1AB"]) as { error: string }).error, /not a ticket key/);
        assert.match(
            (readTicketKeys([]) as { error: string }).error,
            /must be a list of ticket keys such as \["ABC", "XYZ"\]/,
        );
        assert.match((readTicketKeys("ABC") as { error: string }).error, /must be a list/);
        assert.match((readTicketKeys(["ABC", "ABC"]) as { error: string }).error, /ABC is listed twice/);
    });
});

describe("a pattern written by hand stays accepted", () => {
    test("it is a custom pattern, with no examples", () => {
        const one = rule("branchName", "^feature/[a-z]+$");
        assert.equal(one.kind, "custom");
        assert.equal(one.sentence, "Custom pattern");
        assert.deepEqual(one.examples, { pass: [], fail: [] });
        assert.equal(ruleAllows(one, "feature/login"), true);
        assert.equal(ruleAllows(one, "feature/Login"), false);
    });

    test("an empty or invalid one is refused", () => {
        assert.match(errors("prTitle", "")[0] ?? "", /non-empty regular expression/);
        assert.match(errors("prTitle", "(")[0] ?? "", /git\.prTitle is not a valid regular expression/);
    });
});

describe("saying no in words", () => {
    test("a commit message that does not start with a ticket", () => {
        const one = rule("commitMessage", { startsWith: "ticket" }, []);
        assert.equal(
            ruleRefusal(one, "wip stuff", "this commit"),
            "Jig refuses this commit: a commit message starts with a ticket, such as ABC-123 Fix login. A ticket is a project key in capital letters, a dash and a number, such as ABC-123. Yours starts with 'wip'.",
        );
    });

    test("with ticket keys set, the example and the keys come from them, and what else is wrong is said", () => {
        const one = rule("commitMessage", COMMIT);
        assert.equal(
            ruleRefusal(one, "wip stuff", "this commit"),
            "Jig refuses this commit: a commit message starts with a ticket, such as ABC-123 Fix login. It must not contain \"Co-authored-by\". A ticket is ABC-123 or XYZ-123. Yours starts with 'wip'.",
        );
        assert.equal(ruleBreach(one, "ABC-1 Fix\n\nCo-Authored-By: Sam"), 'Yours contains "Co-authored-by".');
        assert.equal(ruleBreach(one, ""), "Yours is empty.");
        assert.equal(ruleBreach(one, "ABC-1 Fix"), undefined);
    });

    test("a branch name says what fits and gives one to try", () => {
        const one = rule("branchName", BRANCH);
        const said = ruleRefusal(one, "wip", "this new branch");
        assert.match(
            said,
            /^Jig refuses this new branch: a branch is feature\/<ticket>, optionally followed by -<word>/,
        );
        assert.match(said, /'wip' does not fit\. Try feature\/ABC-123\.$/);
    });

    test("a custom pattern is named, and shown as it is", () => {
        const said = ruleRefusal(rule("prTitle", "^\\[\\w+\\]"), "Fix", "this pull request");
        assert.equal(
            said,
            "Jig refuses this pull request: a pull request title must match the custom pattern ^\\[\\w+\\]. 'Fix' does not fit.",
        );
    });

    test("what is quoted is cut and has no line breaks", () => {
        const said = ruleBreach(rule("branchName", BRANCH), `wip\n${"x".repeat(100)}`) ?? "";
        assert.ok(!said.includes("\n"));
        assert.ok(said.length < 80);
    });
});

describe("protected branches", () => {
    test("a name is matched whole, and * is any characters", () => {
        const match = protectedMatcher(["main", "release/*", "v*"]);
        assert.equal(match("main"), "main");
        assert.equal(match("release/1.2"), "release/*");
        assert.equal(match("release/1.2/hotfix"), "release/*");
        assert.equal(match("v2"), "v*");
        assert.equal(match("mainline"), undefined);
        assert.equal(match("my-main"), undefined);
        assert.equal(match("release"), undefined);
        assert.equal(protectedMatcher(["a.b"])("axb"), undefined);
    });

    test("the list must be names", () => {
        assert.equal(protectedProblem(["main", "release/*"]), undefined);
        assert.match(protectedProblem("main") ?? "", /git\.protected must be a list of branch names/);
        assert.match(protectedProblem(["a b"]) ?? "", /must be a list/);
        assert.match(protectedProblem([]) ?? "", /must be a list/);
    });
});

describe("a whole section", () => {
    test("it reads every key, and reports by key what it cannot", () => {
        const read = readGitRules({
            ticketKeys: KEYS,
            protected: ["main"],
            branchName: BRANCH,
            commitMessage: COMMIT,
            prTitle: "^x",
            base: "main",
        });
        assert.deepEqual(read.ticketKeys, KEYS);
        assert.deepEqual(read.protected, ["main"]);
        assert.deepEqual(Object.keys(read.rules).sort(), ["branchName", "commitMessage", "prTitle"]);
        assert.deepEqual(read.problems, {});
        const broken = readGitRules({
            ticketKeys: ["x"],
            branchName: { formats: ["{tikcet}"] },
            prTitle: TITLE,
            commitMessage: "^ok",
        });
        assert.deepEqual(Object.keys(broken.problems).sort(), ["branchName", "prTitle", "ticketKeys"]);
        assert.deepEqual(Object.keys(broken.rules), ["commitMessage"]);
        assert.match(broken.problems.prTitle?.[0] ?? "", /uses tickets, and git\.ticketKeys cannot be read/);
    });

    test("nothing set gives nothing, and a section that is not one gives nothing", () => {
        assert.deepEqual(readGitRules({ base: "main" }), { ticketKeys: [], rules: {}, protected: [], problems: {} });
        assert.deepEqual(readGitRules("x"), { ticketKeys: [], rules: {}, protected: [], problems: {} });
        assert.deepEqual(gitRuleProblems({ base: "main" }), []);
        assert.equal(gitRuleProblems({ protected: "main", prTitle: 4 }).length, 2);
    });

    test("yours is laid over the company's as sections are", () => {
        const company = {
            protected: ["main"],
            branchName: { formats: ["a/{ticket}"] },
            commitMessage: { startsWith: "ticket" },
        };
        const mine = { protected: ["main", "dev"], commitMessage: { forbid: ["wip"] }, branchName: "^x$" };
        assert.deepEqual(layerSection(company, mine), {
            protected: ["main", "dev"],
            branchName: "^x$",
            commitMessage: { startsWith: "ticket", forbid: ["wip"] },
        });
        assert.deepEqual(layerSection(company, { branchName: null }), {
            protected: ["main"],
            commitMessage: { startsWith: "ticket" },
        });
        assert.deepEqual(layerSection(undefined, mine), mine);
        assert.deepEqual(layerSection(company, undefined), company);
    });
});

describe("explaining a rule while it is typed", () => {
    test("each format says whether it can be read, and the ones that can still make the sentence", () => {
        const said = explainGitRule("branchName", { formats: ["feature/{ticket}", "bad/{nope}"] }, KEYS);
        assert.deepEqual(
            said.formatProblems?.map((one) => one === null),
            [true, false],
        );
        assert.match(said.formatProblems?.[1] ?? "", /{nope}, which is not a placeholder/);
        assert.match(said.sentence ?? "", /^A branch is feature\/<ticket>\./);
        assert.deepEqual(said.pass.slice(0, 1), ["feature/ABC-123"]);
    });

    test("nothing readable yet gives no sentence", () => {
        assert.equal(explainGitRule("branchName", { formats: ["{nope}"] }, KEYS).sentence, undefined);
        assert.equal(explainGitRule("branchName", { formats: [] }, KEYS).sentence, undefined);
        assert.match(explainGitRule("branchName", { formats: [] }, KEYS).problem ?? "", /must be a list of formats/);
    });

    test("a custom pattern is only called that, and a bad one says why", () => {
        assert.equal(explainGitRule("prTitle", "^x", KEYS).sentence, "Custom pattern");
        assert.match(explainGitRule("prTitle", "(", KEYS).problem ?? "", /not a valid regular expression/);
    });

    test("keys that are not tickets are said, and the rule is still explained", () => {
        const said = explainGitRule("prTitle", TITLE, ["abc"]);
        assert.match(said.problem ?? "", /not a ticket key/);
    });
});

describe("trying a name or message against a rule", () => {
    test("says in words how it fits or not", () => {
        const title = explainGitRule("prTitle", TITLE, KEYS, "ABC-12 Fix");
        assert.deepEqual(title.tried, { fits: true, words: "Fits." });
        assert.deepEqual(explainGitRule("prTitle", TITLE, KEYS, "wip").tried, {
            fits: false,
            words: "Yours starts with 'wip'.",
        });
        assert.deepEqual(explainGitRule("branchName", BRANCH, KEYS, "wip").tried, {
            fits: false,
            words: "'wip' does not fit.",
        });
        assert.equal(explainGitRule("branchName", BRANCH, KEYS, "feature/ABC-1").tried?.fits, true);
    });

    test("a custom pattern is tried too, and nothing is tried without text or without a rule that can be read", () => {
        assert.equal(explainGitRule("prTitle", "^PROJ-", KEYS, "PROJ-1 x").tried?.fits, true);
        assert.equal(explainGitRule("prTitle", "^PROJ-", KEYS, "x").tried?.fits, false);
        assert.equal(explainGitRule("prTitle", TITLE, KEYS, "").tried, undefined);
        assert.equal(explainGitRule("prTitle", "(", KEYS, "x").tried, undefined);
    });

    test("a long text is cut before it is tried", () => {
        const said = explainGitRule("prTitle", "^a", KEYS, `a${"b".repeat(10_000)}`);
        assert.equal(said.tried?.fits, true);
    });
});

describe("the rest of the section", () => {
    test("a base branch is a branch name git takes", () => {
        for (const good of ["main", "develop", "release/1.0", "a_b-c.d"])
            assert.equal(baseProblem(good), undefined, good);
        for (const bad of ["", "-x", "a..b", "a//b", "a/", "a.", ".a", "a/.b", "x.lock", 7, "a b", "x".repeat(201)]) {
            assert.equal(baseProblem(bad), "git.base must be a branch name", String(bad));
        }
    });

    test("the section's problems are the base branch's, the rules', the ticket keys' and the accounts'", () => {
        assert.deepEqual(
            gitSectionProblems({
                base: "main",
                ticketKeys: ["ABC"],
                prTitle: TITLE,
                accounts: { "github.com:acme/*": "acme" },
            }),
            [],
        );
        const said = gitSectionProblems({
            base: "-x",
            ticketKeys: ["abc"],
            commitMessage: { startsWith: "word" },
            accounts: { x: "y" },
        });
        assert.equal(said.length, 4);
        assert.match(said.join("\n"), /git\.base must be a branch name/);
        assert.match(said.join("\n"), /git\.ticketKeys/);
        assert.match(said.join("\n"), /git\.commitMessage/);
        assert.match(said.join("\n"), /git\.accounts\["x"\] must be a remote pattern/);
    });
});
