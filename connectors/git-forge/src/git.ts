// The `git` tool: remote git operations that need the person's SSH agent or credentials, run through Jig outside the
// agent's OS sandbox. `fetch` is an external read (never touches local branches or the working tree); `push` is an
// external write that asks the person with a fingerprinted preview of the push URL, branch and commits, enforces
// `git.protected` and `git.branchName`, never forces or deletes, and automatically honours `"git push"` workflow holds.
import { protectedMatcher, readGitRules, ruleAllows, ruleRefusal } from "@clawdbuilder/jig-policy";
import type { CallClass, EngineTool, JigApi, JsonSchema } from "@clawdbuilder/jig-protocol";
import { InputError } from "@clawdbuilder/jig-runtime";
import { baseBranch } from "./branches.ts";
import type { Call, Planned } from "./call.ts";
import { digest, readOnly } from "./call.ts";
import { describeActions, unknownAction } from "./kit.ts";
import type { ActionTable } from "./kit.ts";
import { checkBranch, checkRemote } from "./names.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { currentBranch, git, gitOut, gitTry, revParse, scrub, summaryOf, T_NETWORK, T_PUSH } from "./run.ts";
import { choice, text } from "./schema.ts";
import { afterLostReply, sendOnce } from "./sent.ts";
import { at, buildTool } from "./tool.ts";

export const GIT_ACTIONS = {
    fetch: {
        summary: "fetch remote branches without changing local branches or the working tree",
        optional: ["repo", "remote", "branch"],
    },
    push: {
        summary: "push a local branch to the remote with upstream tracking (never protected branches, never force)",
        optional: ["repo", "remote", "branch"],
    },
} satisfies ActionTable;

const INPUT: JsonSchema = {
    type: "object",
    properties: {
        action: choice(Object.keys(GIT_ACTIONS), describeActions(GIT_ACTIONS)),
        repo: text(
            "A folder in the workspace, owner/name of one of its folders, or an absolute path in a work tree. Default: the repository of the working folder.",
            1000,
        ),
        remote: text("Remote name; default origin.", 100),
        branch: text(
            "Branch name. fetch: only this remote branch (default: all). push: default the checked-out branch.",
            200,
        ),
    },
    required: ["action"],
    additionalProperties: false,
};

const COMMIT_SHA = /^([0-9a-f]{40}|[0-9a-f]{64})\t/;
const MAX_COMMITS_PREVIEW = 20;

function classifyGit(input: Readonly<Record<string, unknown>>): CallClass | undefined {
    switch (input.action) {
        case "fetch":
            return at("fetch", "external", "read");
        case "push":
            return at("push", "external", "write");
        default:
            return undefined;
    }
}

const remoteBranchRef = (remote: string, branch: string) => ["ls-remote", remote, `refs/heads/${branch}`];

function parseLsRemoteSha(output: string): string | undefined {
    for (const line of output.split("\n")) {
        const match = COMMIT_SHA.exec(line.trim());
        if (match?.[1] !== undefined) return match[1];
    }
    return undefined;
}

function planFetch(params: { repo?: string; remote?: string; branch?: string }, call: Call): Planned {
    const remote = params.remote === undefined ? "origin" : checkRemote(params.remote);
    const branch = params.branch === undefined ? undefined : checkBranch(params.branch);
    return readOnly(
        `git fetch ${remote}${branch === undefined ? "" : ` ${branch}`} in ${params.repo ?? "here"}`,
        async () => {
            const { jig, signal } = call;
            const repo = await resolveRepo(params.repo, call.cwd, jig, signal);
            // Verify the remote exists locally before reaching the network.
            await gitOut(jig, repo.root, ["remote", "get-url", remote], { signal });
            const args =
                branch === undefined
                    ? ["fetch", "--no-progress", remote]
                    : ["fetch", "--no-progress", remote, `refs/heads/${branch}:refs/remotes/${remote}/${branch}`];
            const result = await git(jig, repo.root, args, { signal, timeoutMs: T_NETWORK });
            if (result.code !== 0 || result.timedOut) {
                const reason = result.timedOut
                    ? "timed out"
                    : summaryOf(result.stderr || result.stdout) || `exit ${result.code}`;
                throw new Error(`git fetch failed: ${reason}`);
            }
            const head =
                branch === undefined
                    ? undefined
                    : await revParse(jig, repo.root, `refs/remotes/${remote}/${branch}`, signal);
            const notes = scrub(result.stderr)
                .split("\n")
                .map((line) => line.trimEnd())
                .filter(Boolean)
                .slice(0, 30);
            const header =
                branch === undefined
                    ? `Fetched ${remote} in ${repo.name}.`
                    : `Fetched ${branch} from ${remote} in ${repo.name}${head === undefined ? "" : ` (${remote}/${branch} at ${head.slice(0, 7)})`}.`;
            return {
                text: notes.length === 0 ? header : `${header}\n${notes.join("\n")}`,
                data: { remote, ...(branch === undefined ? {} : { branch }), ...(head === undefined ? {} : { head }) },
            };
        },
    );
}

/** Fail closed if `git` rules cannot be read or `branch` is protected; runs before touching the network. */
function enforceProtectedRules(jig: JigApi, branch: string): ReturnType<typeof readGitRules> {
    const sectionProblems = jig.config.problems("git");
    if (sectionProblems.length > 0) {
        throw new InputError(
            `git push refused: the git section of jig.json has problems (${sectionProblems[0]}), so protected branches and naming rules cannot be checked. Ask the person to run \`jig doctor\``,
        );
    }
    const rules = readGitRules(jig.config.section("git"));
    if (rules.problems.protected !== undefined) {
        throw new InputError(`git push refused: git.protected cannot be read (${rules.problems.protected[0]})`);
    }
    const matched = protectedMatcher(rules.protected)(branch);
    if (matched !== undefined) {
        throw new InputError(
            `git push refused: branch "${branch}" is protected (matches "${matched}" in git.protected); pushing to a protected branch is never allowed from here`,
        );
    }
    return rules;
}

function enforceNewBranchName(rules: ReturnType<typeof readGitRules>, branch: string): void {
    if (rules.problems.branchName !== undefined) {
        throw new InputError(`git push refused: git.branchName cannot be read (${rules.problems.branchName[0]})`);
    }
    const branchRule = rules.rules.branchName;
    if (branchRule !== undefined && !ruleAllows(branchRule, branch)) {
        throw new InputError(ruleRefusal(branchRule, branch, "this branch name"));
    }
}

async function previewCommits(
    repo: Repo,
    remote: string,
    head: string,
    remoteSha: string | undefined,
    call: Call,
): Promise<string[]> {
    const { jig, signal } = call;
    let range: string | undefined;
    if (remoteSha !== undefined && (await revParse(jig, repo.root, remoteSha, signal)) !== undefined) {
        range = `${remoteSha}..${head}`;
    } else {
        try {
            const base = await baseBranch(repo, call);
            const remoteBase = await revParse(jig, repo.root, `refs/remotes/${remote}/${base}`, signal);
            if (remoteBase !== undefined) range = `${remoteBase}..${head}`;
        } catch {
            // Fall back to recent commits on HEAD when no base ref is known.
        }
    }
    const args =
        range === undefined
            ? ["log", "--oneline", "-n", "10", head]
            : ["log", "--oneline", "-n", String(MAX_COMMITS_PREVIEW), range];
    const out = await gitTry(jig, repo.root, args, { signal });
    return (out ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
}

async function pushBranch(
    { repo, remote, branch, head }: { repo: Repo; remote: string; branch: string; head: string },
    call: Call,
) {
    const { jig, signal } = call;
    const short = head.slice(0, 7);
    const sent = await sendOnce({
        signal,
        timeoutMs: T_PUSH,
        send: () =>
            git(
                jig,
                repo.root,
                ["push", "--no-progress", "--set-upstream", remote, `refs/heads/${branch}:refs/heads/${branch}`],
                { signal, timeoutMs: T_PUSH },
            ),
        failure: (result) =>
            new Error(`git push failed: ${summaryOf(result.stderr || result.stdout) || `exit ${result.code}`}`),
    });
    const done = `Pushed ${branch} (${short}) to ${remote} from ${repo.name} (upstream set to ${remote}/${branch}).`;
    if (sent.kind === "sent") return { text: done, data: { remote, branch, head }, facts: { pushed: true } };
    const look = async () => {
        const now = parseLsRemoteSha(
            await gitOut(jig, repo.root, remoteBranchRef(remote, branch), { timeoutMs: T_NETWORK }),
        );
        return now === head ? done : undefined;
    };
    return afterLostReply("git push", sent.why, look, remote);
}

async function planPush(params: { repo?: string; remote?: string; branch?: string }, call: Call): Promise<Planned> {
    const remote = params.remote === undefined ? "origin" : checkRemote(params.remote);
    const { jig, signal } = call;
    const repo = await resolveRepo(params.repo, call.cwd, jig, signal);
    const branch =
        params.branch === undefined ? await currentBranch(jig, repo.root, signal) : checkBranch(params.branch);
    if (!branch) throw new InputError(`HEAD is detached in ${repo.name}; pass branch`);
    const rules = enforceProtectedRules(jig, branch);
    const head = await revParse(jig, repo.root, `refs/heads/${branch}`, signal);
    if (!head) throw new InputError(`branch ${branch} does not exist locally in ${repo.name}`);
    // Where git will really send it. The agent's shell can change this, so it is shown and is part of the approval.
    const urls = scrub(
        await gitOut(jig, repo.root, ["remote", "get-url", "--push", "--all", remote], { signal }),
    ).trim();
    const there = await gitOut(jig, repo.root, remoteBranchRef(remote, branch), { signal, timeoutMs: T_NETWORK });
    const remoteSha = parseLsRemoteSha(there);
    if (remoteSha === undefined) enforceNewBranchName(rules, branch);

    const already = remoteSha === head;
    if (remoteSha !== undefined && !already && (await revParse(jig, repo.root, remoteSha, signal)) !== undefined) {
        const ancestor = await git(jig, repo.root, ["merge-base", "--is-ancestor", remoteSha, head], { signal });
        if (ancestor.code !== 0) {
            throw new InputError(
                `${remote}/${branch} is at ${remoteSha.slice(0, 7)}, which is not an ancestor of ${branch} (${head.slice(0, 7)}); fetch and rebase or merge first (force push is never allowed from here)`,
            );
        }
    }

    const subject = (await gitOut(jig, repo.root, ["log", "-1", "--format=%s", head], { signal })).trim();
    const commits = already ? [] : await previewCommits(repo, remote, head, remoteSha, call);
    const body = [
        `Branch: ${branch} -> ${remote}/${branch} (sets upstream tracking)`,
        `Head: ${head.slice(0, 7)} ${subject}`,
        `Remote tip: ${remoteSha === undefined ? "(new branch)" : remoteSha.slice(0, 7)}`,
        `To: ${urls.split("\n").join(", ")}`,
        ...(commits.length === 0
            ? []
            : [
                  `Commits${commits.length >= MAX_COMMITS_PREVIEW ? ` (latest ${commits.length})` : ` (${commits.length})`}:`,
                  ...commits.map((line) => `  ${line}`),
              ]),
    ].join("\n");

    return {
        preview: {
            summary: `push ${branch} (${head.slice(0, 7)}) to ${remote} from ${repo.name}${already ? "; already up to date" : ""}`,
            body,
            format: "text",
            fingerprint: digest("git_push", repo.root, remote, urls, branch, head, remoteSha ?? null),
        },
        run: async () => {
            if (already) {
                return {
                    text: `${remote}/${branch} is already at ${head.slice(0, 7)}; nothing to push.`,
                    data: { remote, branch, head, already: true },
                    facts: { pushed: false },
                };
            }
            return pushBranch({ repo, remote, branch, head }, call);
        },
    };
}

async function planGit(params: Readonly<Record<string, unknown>>, call: Call): Promise<Planned> {
    const p = params as never;
    switch (params.action) {
        case "fetch":
            return planFetch(p, call);
        case "push":
            return planPush(p, call);
        default:
            throw new Error(unknownAction("git", params.action, Object.keys(GIT_ACTIONS)));
    }
}

export function createGitTool(registered: () => JigApi): EngineTool {
    return buildTool(
        {
            name: "git",
            label: "Git remote",
            description:
                "Remote git operations through Jig (outside the OS sandbox, using the person's git credentials): fetch (read, runs at once) and push (write, asks the person first with the target URL, branch and commits; sets upstream tracking, enforces protected branches and branch naming, and never force-pushes or deletes).",
            input: INPUT,
            table: GIT_ACTIONS,
            classify: classifyGit,
            plan: planGit,
        },
        registered,
    );
}
