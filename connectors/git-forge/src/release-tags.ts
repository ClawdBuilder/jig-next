// The writes of `release` that are git's: `tag_create`, which is local, and `tag_push`, which asks.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned } from "./call.ts";
import { digest } from "./call.ts";
import { checkMessage, checkRemote, checkRev, checkTag } from "./names.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { git, gitOut, gitTry, revParse, scrub, summaryOf, T_NETWORK, T_PUSH } from "./run.ts";
import { afterLostReply, sendOnce } from "./sent.ts";

export async function planTagCreate(
    params: { repo?: string; tag?: string; message?: string; target?: string },
    call: Call,
): Promise<Planned> {
    const tag = checkTag(params.tag);
    const message = checkMessage(params.message);
    const target = params.target === undefined ? "HEAD" : checkRev(params.target, "target");
    const { jig, signal } = call;
    const repo = await resolveRepo(params.repo, call.cwd, jig, signal);
    if (await revParse(jig, repo.root, `refs/tags/${tag}`, signal)) {
        throw new InputError(`tag ${tag} already exists in ${repo.name}; a tag is never moved or deleted from here`);
    }
    const sha = await revParse(jig, repo.root, target, signal);
    if (!sha) throw new InputError(`${target} is not a commit in ${repo.name}`);
    return {
        preview: {
            summary: `tag ${sha.slice(0, 7)} as ${tag} in ${repo.name}`,
            body: message,
            format: "text",
            fingerprint: digest("tag_create", repo.root, tag, sha, message),
        },
        run: async () => {
            await gitOut(jig, repo.root, ["tag", "--annotate", "-m", message, tag, sha], { signal });
            return {
                text: `Created the annotated tag ${tag} at ${sha.slice(0, 7)} in ${repo.name}. It is local until tag_push sends it.`,
                data: { tag, sha },
            };
        },
    };
}

/** What `remote` has under the tag's name: a line of `ls-remote`, or nothing. */
const remoteTag = (remote: string, tag: string) => ["ls-remote", remote, `refs/tags/${tag}`];

interface Push {
    repo: Repo;
    remote: string;
    tag: string;
    /** The tag object, and the commit it stands for. */
    object: string;
    commit: string;
}

async function push({ repo, remote, tag, object, commit }: Push, call: Call) {
    const { jig, signal } = call;
    const short = commit.slice(0, 7);
    const sent = await sendOnce({
        signal,
        timeoutMs: T_PUSH,
        send: () =>
            git(jig, repo.root, ["push", "--no-progress", remote, `refs/tags/${tag}:refs/tags/${tag}`], {
                signal,
                timeoutMs: T_PUSH,
            }),
        failure: (result) =>
            new Error(`git push failed: ${summaryOf(result.stderr || result.stdout) || `exit ${result.code}`}`),
    });
    const done = `Pushed the tag ${tag} (${short}) to ${remote} from ${repo.name}.`;
    if (sent.kind === "sent") return { text: done, data: { tag, commit } };
    const look = async () => {
        const now = await gitOut(jig, repo.root, remoteTag(remote, tag), { timeoutMs: T_NETWORK });
        return now.startsWith(object) ? done : undefined;
    };
    return afterLostReply("git push", sent.why, look, remote);
}

export async function planTagPush(
    params: { repo?: string; tag?: string; remote?: string },
    call: Call,
): Promise<Planned> {
    const tag = checkTag(params.tag);
    const remote = params.remote === undefined ? "origin" : checkRemote(params.remote);
    const { jig, signal } = call;
    const repo = await resolveRepo(params.repo, call.cwd, jig, signal);
    const ref = `refs/tags/${tag}`;
    const object = (await gitTry(jig, repo.root, ["rev-parse", "--verify", "--quiet", ref], { signal }))?.trim();
    if (!object) throw new InputError(`tag ${tag} does not exist in ${repo.name}; tag_create makes it`);
    const commit = (await revParse(jig, repo.root, ref, signal)) ?? object;
    // Where git will really send it. The agent's shell can change this, so it is shown and is part of the approval.
    const urls = scrub(
        await gitOut(jig, repo.root, ["remote", "get-url", "--push", "--all", remote], { signal }),
    ).trim();
    const there = (await gitOut(jig, repo.root, remoteTag(remote, tag), { signal, timeoutMs: T_NETWORK })).trim();
    if (there !== "" && !there.startsWith(object)) {
        throw new InputError(
            `${remote} already has a tag ${tag} that points elsewhere; a pushed tag is never forced or deleted from here`,
        );
    }
    const subject = (await gitOut(jig, repo.root, ["log", "-1", "--format=%s", commit], { signal })).trim();
    const already = there !== "";
    return {
        preview: {
            summary: `push the tag ${tag} (${commit.slice(0, 7)}) to ${remote} from ${repo.name}${already ? "; it is already there" : ""}`,
            body: `Tag ${tag} points at ${commit.slice(0, 7)}: ${subject}\nTo: ${urls.split("\n").join(", ")}`,
            format: "text",
            fingerprint: digest("tag_push", repo.root, remote, urls, tag, object, already),
        },
        run: async () => {
            if (already) return { text: `${remote} already has ${tag} at ${commit.slice(0, 7)}; nothing to push.` };
            return push({ repo, remote, tag, object, commit }, call);
        },
    };
}
