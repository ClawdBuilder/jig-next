// The branch new work starts from and pull requests and releases target.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call } from "./call.ts";
import type { Repo } from "./repo.ts";
import { gitTry, revParse, T_NETWORK } from "./run.ts";

/**
 * The repository's default branch: `origin/HEAD` when that is set, else what the remote says, else a guess of `main`
 * and `master`.
 */
async function defaultBranch(repo: Repo, call: Call): Promise<string | undefined> {
    const { jig, signal } = call;
    const head = await gitTry(jig, repo.root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {
        signal,
    });
    const local = head?.trim().replace(/^origin\//, "");
    if (local) return local;
    const asked = await gitTry(jig, repo.root, ["ls-remote", "--symref", "origin", "HEAD"], {
        signal,
        timeoutMs: T_NETWORK,
    });
    const remote = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(asked ?? "")?.[1];
    if (remote) return remote;
    for (const guess of ["main", "master"]) {
        for (const ref of [`refs/remotes/origin/${guess}`, `refs/heads/${guess}`]) {
            if ((await revParse(jig, repo.root, ref, signal)) !== undefined) return guess;
        }
    }
    return undefined;
}

/** `git.base`, else the default branch. */
export async function baseBranch(repo: Repo, call: Call): Promise<string> {
    const base = call.settings.base ?? (await defaultBranch(repo, call));
    if (!base) throw new InputError(`cannot tell the default branch of ${repo.name}; set git.base in jig.json`);
    return base;
}
