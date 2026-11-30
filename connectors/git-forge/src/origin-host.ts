// The real host behind the host in origin's address. An ssh origin often names an alias from `~/.ssh/config`
// (`git@github.com-work:acme/orders-api.git`): git needs the alias to pick the key, but `gh` and `glab` need the host
// the alias stands for. The GitHub lookup and the choice of forge both ask here, so the two cannot disagree.
//
// The real host is, in this order:
// 1. for an ssh origin, the `hostname` that `ssh -G <host>` prints. `-G` only reads the configuration and never
//    connects. An https origin is not asked: its host is the real one;
// 2. when ssh cannot answer or has nothing to add, the convention: `github.com-<alias>` and `ssh.github.com` are
//    github.com, and `altssh.gitlab.com` is gitlab.com;
// 3. the host itself.
//
// An entry of `git.forges` decides the forge, and an object-form entry with a `host` decides the host too.
import type { Call } from "./call.ts";
import type { Forge, GitSettings } from "./config.ts";

export const GITHUB_COM = "github.com";
export const GITLAB_COM = "gitlab.com";

/** The ssh answer is a few lines read from a file, so a slow one is a stuck one. */
const T_SSH_G = 3000;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** What was settled about a host of origin. */
export interface OriginHost {
    /** The host in origin's address, in lower case. Git keeps using it. */
    alias: string;
    /** The real host, after ssh's answer and the convention. */
    real: string;
    /** The forge that `git.forges` names for the alias or for the real host. */
    configured?: Forge;
    /** The host `gh` or `glab` is told: an object-form entry's own `host`, else the real host. */
    told: string;
    /** Whether `told` is an object-form entry's `host`. */
    explicit: boolean;
}

/** An ssh origin: scp-like (`user@host:path`) or `ssh://`. */
function isSshOrigin(url: string): boolean {
    const address = url.trim();
    if (/^ssh:\/\//i.test(address)) return true;
    return !/^[a-z][a-z0-9+.-]*:\/\//i.test(address) && /^[^@/\s]+@[^/:\s]+:/.test(address);
}

function byConvention(host: string): string {
    if (host.startsWith("github.com-") || host === "ssh.github.com") return GITHUB_COM;
    return host === "altssh.gitlab.com" ? GITLAB_COM : host;
}

/** `hostname` from `ssh -G <host>`, in lower case, or undefined when ssh could not say. */
async function askSsh(host: string, cwd: string, call: Call): Promise<string | undefined> {
    if (!HOST.test(host)) return undefined;
    try {
        const result = await call.jig.exec.run("ssh", ["-G", host], { cwd, timeoutMs: T_SSH_G, input: "" });
        if (result.code !== 0 || result.timedOut) return undefined;
        const name = /^hostname[ \t]+(\S+)[ \t]*$/m.exec(result.stdout)?.[1]?.toLowerCase();
        return name !== undefined && HOST.test(name) ? name : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Settles the host of origin's address. The `git.forges` entry is looked up by the host in the address first, then by
 * the real host, so a self-hosted host named there is found whatever alias reaches it.
 */
export async function originHost(url: string, host: string, cwd: string, call: Call): Promise<OriginHost> {
    const alias = host.toLowerCase();
    const answered = isSshOrigin(url) ? await askSsh(alias, cwd, call) : undefined;
    const real = byConvention(answered ?? alias);
    const entry = call.settings.forges?.[alias] ?? call.settings.forges?.[real];
    const configured = typeof entry === "string" ? entry : entry?.forge;
    const named = typeof entry === "object" ? entry.host : undefined;
    return {
        alias,
        real,
        ...(configured === undefined ? {} : { configured }),
        told: named ?? real,
        explicit: named !== undefined,
    };
}

/** Whether a host that no `git.forges` entry names is GitHub: github.com, or the clone host (an ssh alias for it). */
export function isGithubOrigin(host: OriginHost, settings: GitSettings): boolean {
    return host.real === GITHUB_COM || host.alias === settings.cloneHost.toLowerCase();
}

/** The host `gh` is told for a GitHub origin that no `git.forges` entry names. */
export function githubHostOf(host: OriginHost): string {
    return host.real === host.alias ? GITHUB_COM : host.real;
}

/** Every host `git.accounts` may be keyed to for this origin, in the order to try. */
export function accountHosts(host: OriginHost, settings: GitSettings): string[] {
    const hosts = [host.told];
    if (isGithubOrigin(host, settings)) hosts.push(githubHostOf(host));
    hosts.push(host.real, host.alias);
    return [...new Set(hosts.map((name) => name.toLowerCase()))];
}
