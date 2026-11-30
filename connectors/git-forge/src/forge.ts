// Which forge a repository is on. The decision is made from the host of origin and from the `git.forges` setting, never
// from anything the model says: a call cannot send a pull request to one forge and the credentials of another.
//
// - the host is the real one (see origin-host.ts);
// - github.com (and the configured clone host) is GitHub, run through `gh`;
// - gitlab.com is GitLab, run through `glab`;
// - a host named in `git.forges` is what the setting says, which is how a self-hosted GitLab is told apart;
// - an origin with no host at all (a local path, or no origin) is GitHub: gh then reads the repository's own remotes;
// - any other host is refused with the line that fixes it, because guessing would send a request to the wrong service.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call } from "./call.ts";
import { accountFor } from "./accounts.ts";
import { accountHosts, GITLAB_COM, githubHostOf, isGithubOrigin, originHost } from "./origin-host.ts";
import { originUrl, parseRemote, parseRemotePath } from "./repo.ts";
import type { Remote, Repo } from "./repo.ts";

/** A repository on GitLab: the host glab talks to, and the project's path with all its groups. */
export interface GitlabHome {
    forge: "gitlab";
    host: string;
    /** `acme/orders-api`, or `platform/payments/orders-api` for a project in a subgroup. */
    path: string;
}

/** Where a repository lives. GitHub needs nothing more: `githubRepo` finds the rest. */
export type Home = { forge: "github" } | GitlabHome;

function unknownHost(name: string, host: string, real: string): InputError {
    const through = real === host ? "" : `, which ssh resolves to ${real}`;
    return new InputError(
        `origin of ${name} is on ${host}${through}, which Jig does not know as GitHub or GitLab; name it in jig.json, such as "git": { "forges": { "${real}": "gitlab" } }, ` +
            `or, when it is an ssh alias for a real host, "git": { "forges": { "${host}": { "forge": "github", "host": "github.com" } } }`,
    );
}

/** The forge of the repository, from origin. Throws a one-line refusal for a host it does not know. */
export async function forgeOf(repo: Repo, call: Call): Promise<Home> {
    const url = await originUrl(repo, call.jig, call.signal);
    const remote = parseRemotePath(url);
    if (remote === undefined || url === undefined) return { forge: "github" };
    const origin = await originHost(url, remote.host, repo.root, call);
    if (origin.configured === "gitlab") return { forge: "gitlab", host: origin.told, path: remote.path };
    if (origin.configured === "github" || isGithubOrigin(origin, call.settings)) return { forge: "github" };
    if (origin.real === GITLAB_COM) return { forge: "gitlab", host: GITLAB_COM, path: remote.path };
    throw unknownHost(repo.name, origin.alias, origin.real);
}

/**
 * The GitHub repository behind origin, when origin is on GitHub. `host` in the answer is the host `gh` is told, which is
 * not always the host in origin's address: git goes on using an ssh alias, and no alias is ever put in a `gh` command.
 */
export async function githubRepo(repo: Repo, call: Call): Promise<Remote | undefined> {
    const url = await originUrl(repo, call.jig, call.signal);
    const remote = parseRemote(url);
    if (!remote || url === undefined) return undefined;
    const origin = await originHost(url, remote.host, repo.root, call);
    if (origin.configured === "gitlab") return undefined;
    // An alias ssh cannot resolve is matched by the host the forge configuration or the clone host names.
    const account = accountHosts(origin, call.settings)
        .map((name) => accountFor(call.settings.accounts, `${name}:${remote.slug}`))
        .find((found) => found !== undefined);
    // An account is a name, not a credential: Jig reads its token for one call.
    const withAccount = account === undefined ? {} : { account };
    if (origin.configured === "github") return { ...remote, host: origin.told, ...withAccount };
    return isGithubOrigin(origin, call.settings)
        ? { ...remote, host: githubHostOf(origin), ...withAccount }
        : undefined;
}
