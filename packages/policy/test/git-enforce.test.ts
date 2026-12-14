// The git rules, enforced on the shell commands an agent runs: commit messages, new branch names and protected branches,
// each in the forms git takes them in, following cd, git -C and sh -c, and in a worktree. Repositories are made of git's
// own files (a HEAD and refs), so no git program runs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { checkGitRules, evaluateOperation, gitRulesOf, gitSectionOf, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { Operation } from "@clawdbuilder/jig-protocol";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-policy-git-rules-")));
after(() => rmSync(root, { recursive: true, force: true }));

const home = path.join(root, "home");
const work = path.join(home, "work");

/** A repository of git's own files: a HEAD, and the branches it has. `head` is a branch, or a commit for a detached one. */
function repo(name: string, head: string, branches: readonly string[] = []): string {
    const folder = path.join(work, name);
    const git = path.join(folder, ".git");
    mkdirSync(path.join(git, "refs", "heads"), { recursive: true });
    const sha = "a".repeat(40);
    writeFileSync(path.join(git, "HEAD"), /^[0-9a-f]{40}$/.test(head) ? `${head}\n` : `ref: refs/heads/${head}\n`);
    for (const branch of [head, ...branches]) {
        if (/^[0-9a-f]{40}$/.test(branch)) continue;
        mkdirSync(path.dirname(path.join(git, "refs", "heads", ...branch.split("/"))), { recursive: true });
        writeFileSync(path.join(git, "refs", "heads", ...branch.split("/")), `${sha}\n`);
    }
    return folder;
}

const feature = repo("feature-repo", "feature/ABC-1", ["main", "wip"]);
const onMain = repo("main-repo", "main", ["feature/ABC-1"]);
const onRelease = repo("release-repo", "release/1.0");
const detached = repo("detached-repo", "b".repeat(40), ["main"]);
mkdirSync(path.join(work, "not-a-repo"), { recursive: true });

// A worktree of main-repo: a .git file that points into the shared folder, with a HEAD of its own.
const worktree = path.join(work, "wt-on-main");
mkdirSync(worktree, { recursive: true });
const wtGit = path.join(onMain, ".git", "worktrees", "wt");
mkdirSync(wtGit, { recursive: true });
writeFileSync(path.join(worktree, ".git"), `gitdir: ${wtGit}\n`);
writeFileSync(path.join(wtGit, "HEAD"), "ref: refs/heads/main\n");
writeFileSync(path.join(wtGit, "commondir"), "../..\n");
const wtFeature = path.join(work, "wt-on-feature");
mkdirSync(wtFeature, { recursive: true });
const wtGit2 = path.join(onMain, ".git", "worktrees", "wt2");
mkdirSync(wtGit2, { recursive: true });
writeFileSync(path.join(wtFeature, ".git"), `gitdir: ${wtGit2}\n`);
writeFileSync(path.join(wtGit2, "HEAD"), "ref: refs/heads/feature/ABC-1\n");
writeFileSync(path.join(wtGit2, "commondir"), "../..\n");

const SECTION = {
    ticketKeys: ["ABC", "XYZ"],
    protected: ["main", "release/*"],
    branchName: { formats: ["feature/{ticket}[-{word}]", "INTEG_{ticket}[-{number}]..."] },
    commitMessage: { startsWith: "ticket", forbid: ["Co-authored-by"] },
};

function check(command: string, cwd = feature, section: unknown = SECTION) {
    const op: Operation = { kind: "shell.exec", rawTool: "Bash", command, cwd };
    return checkGitRules(op, { section, cwd: work, home });
}
function refused(command: string, words: RegExp, cwd = feature, section: unknown = SECTION): void {
    const verdict = check(command, cwd, section);
    assert.equal(verdict?.decision, "deny", `${command} -> ${JSON.stringify(verdict)}`);
    assert.match(verdict?.reason ?? "", words, command);
}
function asked(command: string, words: RegExp, cwd = feature): void {
    const verdict = check(command, cwd);
    assert.equal(verdict?.decision, "ask", `${command} -> ${JSON.stringify(verdict)}`);
    assert.match(verdict?.reason ?? "", words, command);
}
function allowed(command: string, cwd = feature, section: unknown = SECTION): void {
    assert.equal(check(command, cwd, section), undefined, command);
}

describe("commit messages", () => {
    test("a message that starts with a ticket is let through, in every way git takes one", () => {
        for (const command of [
            'git commit -m "ABC-123 Fix login"',
            "git commit -m 'XYZ-9: Fix login'",
            'git commit -am "ABC-123 Fix login"',
            'git commit -a -m"ABC-123 Fix login"',
            "git commit --message='ABC-123 Fix login'",
            'git commit --message "ABC-123 Fix login"',
            'git commit --mess "ABC-123 Fix login"',
            'git commit -sm "ABC-123 Fix login"',
            'git commit -m "ABC-123 Fix" -m "A second paragraph."',
            'git -c user.name=Sam commit -m "ABC-123 Fix login"',
            'git commit --no-verify -m "ABC-123 Fix login" -- src/a.ts',
            'GIT_AUTHOR_NAME=Sam git commit -m "ABC-123 Fix login"',
            'git add -A && git commit -m "ABC-123 Fix login" && git status',
        ]) {
            allowed(command);
        }
    });

    test("one that does not is refused, in words, with a way out", () => {
        refused(
            'git commit -m "wip"',
            /^Jig refuses this commit: a commit message starts with a ticket, such as ABC-123 Fix login\./,
        );
        refused('git commit -m "wip"', /A ticket is ABC-123 or XYZ-123\. Yours starts with 'wip'\.$/);
        refused('git commit -am "Fix login"', /Yours starts with 'Fix'/);
        refused("git commit --message=fix", /Yours starts with 'fix'/);
        refused('git commit --mess "fix"', /Yours starts with 'fix'/);
        refused('git commit -m ""', /Yours is empty/);
        refused('git commit -m "abc-123 lower case"', /Yours starts with 'abc-123'/);
    });

    test("the paragraphs are joined as git joins them, so a forbidden line in any of them counts", () => {
        refused(
            'git commit -m "ABC-1 Fix" -m "Co-authored-by: Sam <sam@example.com>"',
            /It must not contain "Co-authored-by"\. .*Yours contains "Co-authored-by"\./,
        );
        refused('git commit -m "ABC-1 Fix" -m "co-AUTHORED-by: Sam"', /Yours contains/);
        refused('git commit -m "Fix" -m "ABC-1"', /Yours starts with 'Fix'/);
    });

    test("a long message in a here-document is read, apostrophes and all", () => {
        const body = (first: string): string =>
            `git commit -m "$(cat <<'EOF'\n${first}\n\nDon't change the parser (it's fragile).\nEOF\n)"`;
        allowed(body("ABC-123 Fix login"));
        refused(body("Fix login"), /Yours starts with 'Fix'/);
        refused(body("ABC-1 Fix\n\nCo-authored-by: Sam"), /Yours contains "Co-authored-by"/);
        allowed(`${body("ABC-123 Fix login")} && git status`);
        refused(`git add . && ${body("nope")}`, /Yours starts with 'nope'/);
    });

    test("what the shell fills in when the command runs cannot be seen, so it asks", () => {
        asked('git commit -m "$MESSAGE"', /cannot see the commit message.*fills it in/);
        asked('git commit -m "$(date)"', /cannot see the commit message/);
        asked('git commit -m "$(cat message.txt)"', /cannot see the commit message/);
        asked('git commit -m "$(cat <<EOF\nABC-1 uses $HOME\nEOF\n)"', /cannot see the commit message/);
        asked('git commit -m "ABC-1 $THING"', /cannot see/);
        allowed("git commit -m 'ABC-1 costs $5'");
    });

    test("a message file inside the repository is read, and any other is asked about", () => {
        writeFileSync(path.join(feature, "good.txt"), "\n\nABC-5 Fix the thing\n\nMore.\n");
        writeFileSync(path.join(feature, "bad.txt"), "Fix the thing\n");
        writeFileSync(path.join(feature, "trailer.txt"), "ABC-5 Fix\n\nCo-authored-by: Sam\n");
        writeFileSync(path.join(work, "outside.txt"), "ABC-5 Fix\n");
        allowed("git commit -F good.txt");
        allowed("git commit --file=good.txt");
        allowed("git commit -F ./good.txt");
        refused("git commit -F bad.txt", /Yours starts with 'Fix'/);
        refused("git commit --file bad.txt", /Yours starts with 'Fix'/);
        refused("git commit -F trailer.txt", /Yours contains "Co-authored-by"/);
        asked("git commit -F missing.txt", /cannot read the commit message file missing\.txt/);
        asked("git commit -F ../outside.txt", /only a file inside the repository is read/);
        asked("git commit -F -", /standard input/);
        asked('git commit -F "$FILE"', /cannot see the commit message/);
        allowed(`cd ${feature} && git commit -F good.txt`, work);
    });

    test("a commit with no message of its own would open an editor, which Jig cannot see: refused", () => {
        refused("git commit", /would open an editor.*Give the message with -m or -F/);
        refused("git commit -a", /would open an editor/);
        refused("git commit --amend", /would open an editor/);
        refused('git commit --amend --edit -m "ABC-1 x"', /would open an editor/);
        refused("git commit -c HEAD", /would open an editor/);
        refused("git commit --no-edit", /would open an editor/);
    });

    test("a message git takes from a commit that exists was judged when it was made, so it goes", () => {
        allowed("git commit --amend --no-edit");
        allowed("git commit -C HEAD");
        allowed("git commit --reuse-message=HEAD");
        allowed("git commit --fixup=abc1234");
        allowed("git commit --squash abc1234");
        // A message given with them is still judged.
        refused('git commit --amend -m "wip"', /Yours starts with 'wip'/);
    });

    test("only a commit is a commit: other git commands and other programs are left alone", () => {
        for (const command of [
            "git status",
            "git log --grep=wip",
            "git diff",
            "git commit-tree abc",
            "echo git commit -m wip",
            "npm test",
        ]) {
            allowed(command);
        }
        allowed('git commit -m "wip"', feature, { base: "main" });
        allowed('git commit -m "wip"', feature, {});
        allowed('git commit -m "wip"', feature, null);
    });

    test("with no rule for the message there is nothing to judge, but a protected branch still holds", () => {
        const only = { protected: ["main"] };
        allowed('git commit -m "wip"', feature, only);
        refused('git commit -m "wip"', /main is a protected branch/, onMain, only);
    });
});

describe("protected branches", () => {
    test("a commit on one is refused, whatever the message", () => {
        refused(
            'git commit -m "ABC-1 Fix"',
            /^Jig refuses this commit: main is a protected branch \(git\.protected in Jig's settings\)\. Work on a branch of your own, such as: git switch -c feature\/ABC-123/,
            onMain,
        );
        refused('git commit -m "ABC-1 Fix"', /release\/1\.0 is a protected branch/, onRelease);
        allowed('git commit -m "ABC-1 Fix"', detached);
        allowed('git commit -m "ABC-1 Fix"', feature);
    });

    test("the folder is the command's: cd, git -C, sh -c and bash -c are followed", () => {
        const wrong = /main is a protected branch/;
        refused('cd ../main-repo && git commit -m "ABC-1 Fix"', wrong);
        refused('git -C ../main-repo commit -m "ABC-1 Fix"', wrong);
        refused(`git -C ${onMain} commit -m "ABC-1 Fix"`, wrong);
        refused('git -C .. -C main-repo commit -m "ABC-1 Fix"', wrong);
        refused("sh -c 'cd ../main-repo && git commit -m \"ABC-1 Fix\"'", wrong);
        refused("bash -c \"git -C ../main-repo commit -m 'ABC-1 Fix'\"", wrong);
        refused('(cd ../main-repo; git commit -m "ABC-1 Fix")', wrong);
        refused('echo done; cd ../main-repo; git commit -m "ABC-1 Fix"', wrong);
        refused('git commit -m "ABC-1 Fix"', wrong, path.join(onMain, "src"));
        allowed('cd ../main-repo && cd ../feature-repo && git commit -m "ABC-1 Fix"');
        allowed(`cd ${feature} && git commit -m "ABC-1 Fix"`, onMain);
    });

    test("a folder the shell works out cannot be told, so it asks", () => {
        asked('cd "$REPO" && git commit -m "ABC-1 Fix"', /cannot tell which folder.*git\.protected/);
        asked('git -C "$REPO" commit -m "ABC-1 Fix"', /cannot tell which folder/);
        asked('git -C "$(pwd)/../main-repo" commit -m "ABC-1 Fix"', /cannot tell which folder/);
    });

    test("a worktree has a HEAD of its own", () => {
        refused('git commit -m "ABC-1 Fix"', /main is a protected branch/, worktree);
        allowed('git commit -m "ABC-1 Fix"', wtFeature);
        refused('git -C ../wt-on-main commit -m "ABC-1 Fix"', /main is a protected branch/);
        allowed('git -C ../wt-on-feature commit -m "ABC-1 Fix"');
    });

    test("a folder that is no repository has no branch to protect, and the message is still judged", () => {
        allowed('git commit -m "ABC-1 Fix"', path.join(work, "not-a-repo"));
        refused('git commit -m "wip"', /Yours starts with 'wip'/, path.join(work, "not-a-repo"));
    });

    test("a checkout earlier in the same command moves HEAD for what comes after it", () => {
        const wrong = /main is a protected branch/;
        refused('git checkout main && git commit -m "ABC-1 Fix"', wrong);
        refused('git switch main && git commit -m "ABC-1 Fix"', wrong);
        refused("git checkout main; git merge feature/ABC-1", wrong);
        refused('git checkout . && git commit -m "ABC-1 Fix"', wrong, onMain);
        refused('git checkout -- a.ts && git commit -m "ABC-1 Fix"', wrong, onMain);
        refused('git checkout feature/ABC-1 -- a.ts && git commit -m "ABC-1 Fix"', wrong, onMain);
        allowed('git checkout feature/ABC-1 && git commit -m "ABC-1 Fix"', onMain);
        allowed('git switch feature/ABC-1 && git commit -m "ABC-1 Fix"', onMain);
        allowed('git checkout -b feature/ABC-9 && git commit -m "ABC-9 Fix"', onMain);
        allowed('git switch -c feature/ABC-9 && git commit -m "ABC-9 Fix"', onMain);
        asked('git switch - && git commit -m "ABC-1 Fix"', /cannot read which branch/, onMain);
        // Reading and checking out a protected branch is fine on its own.
        allowed("git checkout main");
        allowed("git switch release/1.0");
        allowed("git log main..HEAD");
        allowed("git diff main");
    });

    test("merge, rebase and the others that add to the branch are refused on one", () => {
        for (const command of [
            "git merge feature/ABC-1",
            "git merge --no-ff feature/ABC-1",
            "git rebase feature/ABC-1",
            "git cherry-pick abc1234",
            "git revert abc1234",
            "git am patch.mbox",
        ]) {
            refused(
                command,
                /^Jig refuses this (merge|rebase|cherry-pick|revert|am): main is a protected branch/,
                onMain,
            );
            allowed(command, feature);
        }
        allowed("git merge --abort", onMain);
        allowed("git rebase --abort", onMain);
        allowed("git cherry-pick --quit", onMain);
        // Updating from the remote is how a protected branch is kept current.
        allowed("git pull", onMain);
        allowed("git fetch origin", onMain);
        refused("git merge --continue", /protected/, onMain);
    });

    test("rebase names the branch that changes: the last word, when there are two", () => {
        refused("git rebase feature/ABC-1 main", /^Jig refuses this rebase: main is a protected branch/);
        allowed("git rebase main feature/ABC-1", onMain);
        allowed("git rebase --onto main wip feature/ABC-1", onMain);
    });

    test("a push to one is refused, and a push of any other branch goes", () => {
        for (const command of [
            "git push origin main",
            "git push origin +main",
            "git push --force origin main",
            "git push -f origin main",
            "git push --force-with-lease origin main",
            "git push origin HEAD:main",
            "git push origin feature/ABC-1:main",
            "git push origin HEAD:refs/heads/main",
            "git push origin refs/heads/feature/ABC-1:refs/heads/main",
            "git push origin feature/ABC-1:release/1.0",
            "git push -u origin main",
            "git push --repo=origin main",
        ]) {
            refused(command, /protected branch.*pull request/);
        }
        allowed("git push");
        allowed("git push origin");
        allowed("git push -u origin HEAD");
        allowed("git push origin feature/ABC-1");
        allowed("git push --force-with-lease origin feature/ABC-1");
        allowed("git push origin feature/ABC-1:feature/ABC-1");
        allowed("git push --tags");
        allowed("git push origin tag v1.0.0");
        allowed("git push origin refs/tags/v1.0.0");
    });

    test("a push with no branch named sends the current one", () => {
        refused("git push", /Jig refuses this push: main is a protected branch/, onMain);
        refused("git push origin", /protected branch/, onMain);
        refused("git push -u origin HEAD", /protected branch/, onMain);
        refused("git push origin HEAD", /protected branch/, onMain);
        refused("git push origin HEAD:main", /protected branch/, feature);
        allowed("git push origin HEAD:feature/ABC-1", onMain);
        refused("git push", /release\/1\.0 is a protected branch/, onRelease);
        allowed("git push", detached);
        refused("git push", /main is a protected branch/, worktree);
    });

    test("taking a protected branch away, or pushing to every branch, is refused", () => {
        refused("git push origin --delete main", /^Jig refuses this delete: main is a protected branch/);
        refused("git push origin main", /^Jig refuses this push: main is a protected branch/);
        refused("git push origin -d release/1.0", /^Jig refuses this delete: release\/1\.0 is a protected branch/);
        refused("git push origin :main", /^Jig refuses this delete: main is a protected branch/);
        allowed("git push origin --delete feature/ABC-1");
        allowed("git push origin :feature/ABC-1");
        refused("git push --all", /--all would push every branch/);
        refused("git push --mirror origin", /--mirror would push every branch/);
        refused("git push origin refs/heads/*:refs/heads/*", /a pattern could take in protected branches/);
        refused("git branch -D main", /^Jig refuses to delete this branch: main is a protected branch/);
        refused("git branch -d release/1.0", /release\/1\.0 is a protected branch/);
        refused("git branch --delete --force main", /protected/);
        refused("git branch -D feature/ABC-1 main", /protected/);
        allowed("git branch -D feature/ABC-1");
        allowed("git branch -dr origin/main");
        refused("git branch -m main old-main", /to rename this branch: main is a protected branch/);
        refused("git branch -M main old-main", /protected/);
        refused("git branch --move release/1.0 release/1.1", /protected/);
        refused("git branch -m feature/ABC-1 main", /to overwrite this branch: main is a protected branch/);
        refused("git branch -m feature/ABC-3", /Jig refuses this new branch name|protected/, onMain);
        refused("git branch -f main HEAD~1", /to reset this branch: main is a protected branch/);
        refused("git checkout -B main", /to reset this branch: main is a protected branch/);
        refused("git switch -C main", /to reset this branch/);
        allowed("git branch --list main");
        allowed("git branch -a");
        allowed("git branch --show-current");
        allowed("git branch -vv");
        allowed("git branch --contains main");
    });

    test("a list that is not one is a configuration problem, said by name, and stops what it would judge", () => {
        const broken = { ...SECTION, protected: "main" };
        refused(
            'git commit -m "ABC-1 Fix"',
            /^Jig cannot read git\.protected in Jig's settings, so it cannot judge this commit \(git\.protected must be a list of branch names.*\)\. Ask the person to run `jig doctor`\.$/,
            feature,
            broken,
        );
        refused("git push origin main", /cannot read git\.protected/, feature, broken);
        refused("git branch -D feature/ABC-1", /cannot read git\.protected/, feature, broken);
        allowed("git checkout -b feature/ABC-2", feature, broken);
        allowed("git status", feature, broken);
    });
});

describe("branch names", () => {
    test("a new branch must follow the rule, however it is made", () => {
        for (const command of [
            "git checkout -b feature/ABC-123",
            "git checkout -b feature/XYZ-9-login",
            "git checkout -b INTEG_ABC-7-2-3 origin/main",
            "git switch -c feature/ABC-123",
            "git switch --create feature/ABC-123",
            "git switch -cfeature/ABC-123",
            "git branch feature/ABC-123",
            "git branch feature/ABC-123 main",
            "git worktree add -b feature/ABC-123 ../wt",
            "git worktree add ../INTEG_ABC-7",
            "git worktree add ../elsewhere feature/ABC-1",
            "git checkout feature/ABC-1",
            "git checkout -B feature/ABC-124",
            "git branch -m feature/ABC-125",
            "git branch -c feature/ABC-1 feature/ABC-126",
        ]) {
            allowed(command);
        }
        const wrong =
            /^Jig refuses this new branch( name)?: a branch is feature\/<ticket>, optionally followed by -<word>, or INTEG_<ticket> followed by any number of -<number>\. A ticket is ABC-123 or XYZ-123\. '[^']+' does not fit\. Try feature\/ABC-123\.$/;
        for (const command of [
            "git checkout -b wip",
            "git checkout -B wip",
            "git checkout --orphan wip",
            "git switch -c my-fix",
            "git switch -C my-fix",
            "git switch --create=my-fix",
            "git branch wip2",
            "git branch wip2 main",
            "git worktree add -b wip ../wt",
            "git worktree add -B wip ../wt",
            "git worktree add ../wip",
            "git worktree add ../feature/ABC-123",
            "git branch -m wip",
            "git branch -m feature/ABC-1 wip",
            "git branch -c feature/ABC-1 wip",
        ]) {
            refused(command, wrong);
        }
    });

    test("only a new name is judged: existing ones, lists and deletions go", () => {
        for (const command of [
            "git branch",
            "git branch -a",
            "git branch --list 'wip*'",
            "git branch -d wip",
            "git branch -D wip",
            "git branch --set-upstream-to=origin/wip",
            "git branch -u origin/wip",
            "git checkout wip",
            "git switch wip",
            "git checkout -- wip.txt",
            "git worktree list",
            "git worktree remove ../wip",
            "git worktree add ../elsewhere wip",
            "git worktree add --detach ../wip",
        ]) {
            allowed(command);
        }
    });

    test("a name pushed under a new name on the remote is judged, and a branch pushed as it is is not", () => {
        refused("git push origin HEAD:wip", /Jig refuses this new branch: a branch is feature/);
        refused("git push origin feature/ABC-1:my-fix", /'my-fix' does not fit/);
        refused("git push origin +wip:my-fix", /'my-fix' does not fit/);
        refused("git push origin HEAD:refs/heads/my-fix", /'my-fix' does not fit/);
        allowed("git push -u origin HEAD:feature/ABC-200");
        allowed("git push origin feature/ABC-1:feature/XYZ-3");
        allowed("git push origin wip");
        allowed("git push origin HEAD");
    });

    test("a name the shell fills in cannot be seen, so it asks", () => {
        asked('git checkout -b "$BRANCH"', /cannot see the branch name.*git\.branchName/);
        asked('git switch -c "feature/$TICKET"', /cannot see the branch name/);
        asked('git push origin "HEAD:$NAME"', /cannot see the branch to push/);
        allowed('git checkout "$BRANCH"');
    });

    test("a name with no rule for names is not judged", () => {
        allowed("git checkout -b wip", feature, { protected: ["main"] });
        allowed("git switch -c wip", feature, {});
        allowed("git switch -c wip", feature, null);
    });

    test("a rule that cannot be read stops what it would judge, and says which", () => {
        const broken = { ...SECTION, branchName: { formats: ["feature/{tikcet}"] } };
        refused(
            "git checkout -b feature/ABC-1",
            /^Jig cannot read git\.branchName in Jig's settings, so it cannot judge this new branch \(git\.branchName\.formats\[0\]: "feature\/{tikcet}" has {tikcet}, which is not a placeholder.*\)\. Ask the person to run `jig doctor`\.$/,
            feature,
            broken,
        );
        refused("git push origin HEAD:feature/ABC-2", /cannot read git\.branchName/, feature, broken);
        allowed('git commit -m "ABC-1 Fix"', feature, broken);
        const noKeys = { ...SECTION, ticketKeys: ["x"] };
        refused(
            "git checkout -b feature/ABC-1",
            /cannot read git\.branchName.*git\.ticketKeys cannot be read/,
            feature,
            noKeys,
        );
        refused('git commit -m "ABC-1 Fix"', /cannot read git\.commitMessage/, feature, noKeys);
        const badMessage = { ...SECTION, commitMessage: { startsWith: "word" } };
        refused(
            'git commit -m "ABC-1 Fix"',
            /cannot read git\.commitMessage.*startsWith must be "ticket"/,
            feature,
            badMessage,
        );
    });
});

describe("through evaluateOperation, as the hook calls it", () => {
    const configFolder = path.join(home, ".config", "jig");
    mkdirSync(configFolder, { recursive: true });
    let count = 0;
    function configOf(value: unknown) {
        const file = path.join(root, `jig-${++count}.json`);
        writeFileSync(file, JSON.stringify(value));
        return loadPolicyConfig({ file });
    }
    const judge = (command: string, config: ReturnType<typeof configOf>, cwd = feature, hasUI = false) =>
        evaluateOperation(
            { kind: "shell.exec", rawTool: "Bash", command, cwd },
            { config, cwd, home, env: { JIG_STATE_DIR: path.join(root, "state") }, hasUI },
        );

    test("a refusal is a gate's, with the sentence for the model, and a call that breaks nothing goes", () => {
        const config = configOf({ git: SECTION });
        const denied = judge('git commit -m "wip"', config);
        assert.equal(denied.finalDecision, "deny");
        assert.equal(denied.finalSource, "gate");
        assert.match(denied.finalReason ?? "", /^Jig refuses this commit: a commit message starts with a ticket/);
        assert.equal(denied.gitRule?.decision, "deny");
        assert.equal(judge('git commit -m "ABC-1 Fix"', config).finalDecision, "allow");
        assert.equal(judge("git status", config).gitRule, undefined);
        assert.equal(judge('git commit -m "ABC-1 Fix"', config, onMain).finalDecision, "deny");
    });

    test("what cannot be seen asks where there is a screen, and is refused where there is none", () => {
        const config = configOf({ git: SECTION });
        const withScreen = judge('git commit -m "$MESSAGE"', config, feature, true);
        assert.equal(withScreen.finalDecision, "ask");
        assert.equal(withScreen.finalSource, "gate");
        const without = judge('git commit -m "$MESSAGE"', config, feature, false);
        assert.equal(without.finalDecision, "deny");
        assert.match(
            without.finalReason ?? "",
            /^this call needs approval and there is no screen to ask on: Jig cannot see the commit message/,
        );
    });

    test("the section is the company's laid under yours, and a null of yours takes a rule out", () => {
        const company = path.join(root, "company.json");
        writeFileSync(
            company,
            JSON.stringify({ git: { protected: ["main"], commitMessage: { startsWith: "ticket" } } }),
        );
        const mine = path.join(root, "mine.json");
        writeFileSync(
            mine,
            JSON.stringify({ extends: company, git: { ticketKeys: ["ABC"], commitMessage: { forbid: ["wip"] } } }),
        );
        const config = loadPolicyConfig({ file: mine });
        assert.deepEqual(gitRulesOf(config).protected, ["main"]);
        assert.deepEqual(gitRulesOf(config).ticketKeys, ["ABC"]);
        assert.equal(judge('git commit -m "ABC-1 wip"', config).finalDecision, "deny");
        assert.equal(judge('git commit -m "ABC-1 Fix"', config).finalDecision, "allow");
        assert.equal(judge('git commit -m "ABC-1 Fix"', config, onMain).finalDecision, "deny");
        const lifted = path.join(root, "lifted.json");
        writeFileSync(lifted, JSON.stringify({ extends: company, git: { commitMessage: null, protected: [] } }));
        assert.deepEqual(gitSectionOf(loadPolicyConfig({ file: lifted })), { protected: [] });
    });

    test("a section under `sections` counts the same, and no section judges nothing", () => {
        assert.equal(judge('git commit -m "wip"', configOf({ sections: { git: SECTION } })).finalDecision, "deny");
        assert.equal(judge('git commit -m "wip"', configOf({})).finalDecision, "allow");
    });

    test("a call that is not a shell command is not read for git", () => {
        const config = configOf({ git: SECTION });
        const op: Operation = {
            kind: "tool.call",
            rawTool: "other",
            input: { command: 'git commit -m "wip"' },
            cwd: feature,
        };
        assert.equal(
            evaluateOperation(op, {
                config,
                cwd: feature,
                home,
                env: { JIG_STATE_DIR: path.join(root, "state") },
                hasUI: true,
            }).gitRule,
            undefined,
        );
    });
});
