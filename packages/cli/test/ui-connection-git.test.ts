// The git section in the workbench: its rules said in words, the form's values, a draft that changes them, and a rule
// explained while it is typed. A draft is applied to the person's own text and nothing is written.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiConnectionDraft } from "@clawdbuilder/jig-ui";
import { applyDraft, parseDraft } from "../src/ui-connection-draft.ts";
import { explainRequest, gitViewOf } from "../src/ui-connection-git.ts";
import { connectionForm } from "../src/ui-connection-form.ts";

const folder = mkdtempSync(path.join(tmpdir(), "jig-cli-git-"));
after(() => rmSync(folder, { recursive: true, force: true }));
let count = 0;

const COMPANY = {
    locks: ["git.accounts"],
    git: {
        base: "main",
        protected: ["main", "release/*"],
        ticketKeys: ["ABC", "XYZ"],
        commitMessage: { startsWith: "ticket", forbid: ["Co-authored-by"] },
        accounts: { "github.com:acme/*": "acme-work" },
    },
};

function world(own: string | undefined, company: Record<string, unknown> | undefined = COMPANY) {
    const dir = path.join(folder, String(++count));
    mkdirSync(dir);
    if (company !== undefined) writeFileSync(path.join(dir, "company.json"), JSON.stringify(company));
    const file = path.join(dir, "jig.json");
    if (own !== undefined) writeFileSync(file, own);
    return { file, text: own, jig: loadPolicyConfig({ file }) };
}

const EXTENDS = '"extends": "./company.json"';
const draft = (values: Record<string, unknown>, action: "add" | "edit" | "remove" = "edit"): UiConnectionDraft => ({
    ...(action === "add" ? {} : { id: "git" }),
    connector: "git",
    action,
    values,
});

function run(base: ReturnType<typeof world>, one: UiConnectionDraft) {
    const parsed = parseDraft(one);
    if ("refusal" in parsed) return { ok: false as const, problems: [parsed.refusal] };
    return applyDraft(parsed.draft, base);
}
function applied(base: ReturnType<typeof world>, one: UiConnectionDraft): string {
    const result = run(base, one);
    assert.ok(result.ok, JSON.stringify(result));
    return result.text;
}
function refused(base: ReturnType<typeof world>, one: UiConnectionDraft): string {
    const result = run(base, one);
    assert.equal(result.ok, false, JSON.stringify(result));
    return result.ok ? "" : (result.problems[0] ?? "");
}

describe("the git section as a page shows it", () => {
    test("says each rule in a sentence with examples, the lists with where they came from, and the accounts in order", () => {
        const mine = `{ ${EXTENDS}, "git": {
            "branchName": { "formats": ["feature/{ticket}[-{word}]"] },
            "prTitle": "^PROJ-",
            "protected": ["main", "release/*", "hotfix/*"],
            "accounts": { "github.com:me/*": "me" }
        } }`;
        const { jig } = world(mine);
        const view = gitViewOf(jig);
        assert.ok(view);
        assert.deepEqual(view.ticketKeys, { items: ["ABC", "XYZ"], origin: "company" });
        assert.deepEqual(view.protected?.items, ["main", "release/*", "hotfix/*"]);
        assert.equal(view.protected?.origin, "yours-over-company");
        assert.deepEqual(
            view.rules.map((one) => [one.name, one.kind, one.origin]),
            [
                ["branchName", "template", "yours"],
                ["commitMessage", "template", "company"],
                ["prTitle", "custom", "yours"],
            ],
        );
        const [branch, commit, title] = view.rules;
        assert.match(branch?.sentence ?? "", /^A branch is feature\/<ticket>/);
        assert.deepEqual(branch?.pass.slice(0, 1), ["feature/ABC-123"]);
        assert.match(commit?.sentence ?? "", /^A commit message starts with a ticket/);
        assert.deepEqual([title?.sentence, title?.pattern, title?.pass], ["Custom pattern", "^PROJ-", []]);
        assert.deepEqual(title?.value, "^PROJ-");
        // Yours first, as the runtime orders them; the company's after. The company locks the whole map.
        assert.deepEqual(view.accounts, [
            { remote: "github.com:me/*", account: "me", origin: "yours", locked: true },
            { remote: "github.com:acme/*", account: "acme-work", origin: "company", locked: true },
        ]);
    });

    test("a rule that cannot be read is shown as that, with why, and the others still say their words", () => {
        const { jig } = world(
            `{ "git": { "ticketKeys": ["ABC"], "branchName": { "formats": ["feature/{tikcet}"] }, "prTitle": { "startsWith": "ticket" } } }`,
            undefined,
        );
        const view = gitViewOf(jig);
        const [branch, title] = view?.rules ?? [];
        assert.deepEqual([branch?.kind, branch?.sentence, branch?.value], ["invalid", "", undefined]);
        assert.match(branch?.problems[0] ?? "", /{tikcet}.*not a placeholder/);
        assert.equal(title?.kind, "template");
    });

    test("there is no view without a git section", () => {
        assert.equal(gitViewOf(world(undefined, undefined).jig), undefined);
    });
});

describe("the form of the git section", () => {
    test("holds yours and your company's apart, and what is locked", () => {
        const { jig } = world(
            `{ ${EXTENDS}, "git": { "base": "develop", "accounts": { "github.com:me/api-token": "me" } } }`,
        );
        const form = connectionForm(jig, { id: "git" });
        assert.ok(form);
        assert.deepEqual([form.connector, form.id, form.exists, form.own], ["git", "git", true, true]);
        assert.deepEqual(form.values, { base: "develop", accounts: { "github.com:me/api-token": "me" } });
        assert.equal((form.defaults.protected as string[]).length, 2);
        assert.deepEqual(form.locked, ["accounts"]);
    });

    test("a remote that ends in a word that looks like a secret is a name, and is not hidden", () => {
        const { jig } = world(`{ "git": { "accounts": { "github.com:me/api-token": "me" } } }`, undefined);
        assert.deepEqual(connectionForm(jig, { id: "git" })?.values, { accounts: { "github.com:me/api-token": "me" } });
    });

    test("a new git section can be added when there is none", () => {
        const form = connectionForm(world(undefined, undefined).jig, { connector: "git" });
        assert.deepEqual([form?.exists, form?.own, form?.values], [false, false, {}]);
    });
});

describe("a change to the git section", () => {
    const MINE = `{
    ${EXTENDS},
    "git": {
        "base": "develop",
        "protected": ["main"]
    },
    "rules": []
}
`;

    test("edits what it covers and leaves the rest of the file as it was", () => {
        const text = applied(world(MINE), draft({ base: "trunk", branchName: { formats: ["feature/{ticket}"] } }));
        assert.match(text, /"base": "trunk"/);
        assert.match(text, /"branchName": \{\s*"formats": \["feature\/\{ticket\}"\]\s*\}/);
        assert.match(text, /"rules": \[\]/);
        assert.match(text, /"protected": \["main"\]/);
    });

    test("a null takes your own value out, and a null inside a rule takes out what the company's file says", () => {
        const text = applied(world(MINE), draft({ base: null, commitMessage: { startsWith: null, forbid: ["wip"] } }));
        assert.doesNotMatch(text, /"base"/);
        assert.match(text, /"startsWith": null/);
        assert.match(text, /"forbid": \["wip"\]/);
    });

    test("a rule the hook could not read is refused with the rule's own words, and the file is not touched", () => {
        const world1 = world(MINE);
        assert.match(
            refused(world1, draft({ branchName: { formats: ["feature/{tikcet}"] } })),
            /git\.branchName\.formats\[0\].*{tikcet}.*not a placeholder/,
        );
        assert.match(
            refused(world1, draft({ commitMessage: { startsWith: "word" } })),
            /git\.commitMessage\.startsWith must be "ticket"/,
        );
        assert.match(refused(world1, draft({ prTitle: "(" })), /git\.prTitle is not a valid regular expression/);
        assert.match(refused(world1, draft({ ticketKeys: ["abc"] })), /git\.ticketKeys/);
        assert.match(refused(world1, draft({ protected: "main" })), /git\.protected must be a list of branch names/);
        assert.match(refused(world1, draft({ base: "a..b" })), /git\.base must be a branch name/);
        assert.match(refused(world1, draft({ accounts: { "github.com": "x" } })), /remote pattern/);
        assert.equal(world1.text, MINE);
    });

    test("a problem the section already had does not stop a change that is about something else", () => {
        const broken = `{ "git": { "base": "main", "prTitle": "(" } }`;
        const text = applied(world(broken, undefined), draft({ base: "develop" }));
        assert.match(text, /"base": "develop"/);
        assert.match(
            refused(world(broken, undefined), draft({ prTitle: "[" })),
            /prTitle is not a valid regular expression/,
        );
    });

    test("a locked value cannot be set, and a rule the company gives can be added to but not made null at its lock", () => {
        assert.match(
            refused(world(MINE), draft({ accounts: { "github.com:me/*": "me" } })),
            /"git\.accounts" is locked by a company file/,
        );
        const company = { locks: ["git.commitMessage"], git: { commitMessage: { startsWith: "ticket" } } };
        assert.match(
            refused(world(`{ ${EXTENDS} }`, company), draft({ commitMessage: { forbid: ["wip"] } })),
            /locked by a company file/,
        );
    });

    test("the card is added when there is no section, and removed with a warning that says what is lost", () => {
        const empty = world(undefined, undefined);
        const text = applied(
            empty,
            draft({ protected: ["main"], ticketKeys: ["ABC"], prTitle: { startsWith: "ticket" } }, "add"),
        );
        assert.deepEqual(JSON.parse(text), {
            git: { protected: ["main"], ticketKeys: ["ABC"], prTitle: { startsWith: "ticket" } },
        });
        const removing = parseDraft(draft({}, "remove"));
        assert.ok("draft" in removing);
        const gone = applyDraft(removing.draft, world(MINE));
        assert.ok(gone.ok);
        assert.doesNotMatch(gone.text, /"git"/);
        assert.match(gone.warnings.join(" "), /no longer held to your own git rules/);
    });

    test("an add for a section that exists, and an edit with nothing new, are refused in words", () => {
        assert.match(refused(world(MINE), draft({ base: "x" }, "add")), /exists already/);
        assert.match(refused(world(MINE), draft({ base: "develop" })), /Nothing changes/);
    });

    test("only the keys the form covers can be sent", () => {
        const said = parseDraft(draft({ prTemplate: "x.md" }));
        assert.deepEqual(said, { refusal: 'The form does not cover "prTemplate". Change it in jig.json by hand.' });
        const sneaky = parseDraft({ ...draft({}), environment: "qa" });
        assert.ok("refusal" in sneaky);
    });

    test("a name that looks like a secret is not read as one", () => {
        const open = { git: { base: "main" } };
        const text = applied(
            world(`{ ${EXTENDS}, "git": {} }`, open),
            draft({ accounts: { "github.com:me/api-token": "me" } }),
        );
        assert.match(text, /"github.com:me\/api-token": "me"/);
    });
});

describe("explaining a rule while it is typed", () => {
    test("says the sentence, the examples and how a try fares", () => {
        const said = explainRequest({
            name: "branchName",
            value: { formats: ["feature/{ticket}"] },
            ticketKeys: ["ABC"],
            attempt: "wip",
        });
        assert.match(said.sentence ?? "", /^A branch is feature\/<ticket>/);
        assert.deepEqual(said.pass.slice(0, 1), ["feature/ABC-123"]);
        assert.deepEqual(said.tried, { fits: false, words: "'wip' does not fit." });
    });

    test("a request that is not one is an answer with a problem, never a throw", () => {
        for (const bad of [
            undefined,
            7,
            { name: "other" },
            { name: "prTitle", value: "x".repeat(7000) },
            { name: "prTitle", value: "^a", ticketKeys: "ABC" },
            { name: "prTitle", value: "^a", ticketKeys: Array(51).fill("ABC") },
            { name: "prTitle", value: "^a", attempt: "x".repeat(301) },
        ]) {
            assert.match(explainRequest(bad).problem ?? "", /not a rule the page can explain/);
        }
    });
});
