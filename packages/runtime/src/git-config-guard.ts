// `.git/config` is writable from the agent's shell (remotes, tracking and `git config` have to work there), but Jig's
// tools run git outside the sandbox with the user's credentials, in repositories the agent can write to. A command or
// a redirect planted in a repository's own configuration would then run on an approved fetch or push. So before git
// runs, the repository's local configuration is checked, and a key that makes git run a program or redirect a
// remote refuses the call in one line. Normal configuration (remote.*, branch.*, user.*, core.bare, ...) passes.
//
// The check is read-only and cached by the configuration files' stat, so after the first call it costs a few stats.
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { isDangerousGitSetting, refusalFromList } from "@clawdbuilder/jig-policy";
import path from "node:path";

// The deny list and the reading of `git config --list` are the policy package's, shared with the daemon.
export { isDangerousGitSetting, refusalFromList };

/** Whether git would run a program or redirect a remote because of this key. Case does not matter, as in git. */
export function isDangerousKey(key: string, value?: string): boolean {
    return isDangerousGitSetting(key, value);
}

// ---- finding and caching ----------------------------------------------------------------------------------------------

/** The git directory of a checkout, and the common one it shares with its linked worktrees. */
interface GitDirs {
    gitDir: string;
    commonDir: string;
}

/**
 * The git directories of the checkout in `dir`: `.git` itself, or for a linked worktree the folder its `.git` file
 * points at plus, through `commondir`, the common one. Undefined when `dir` is no checkout.
 */
function gitDirsOf(dir: string): GitDirs | undefined {
    const dotGit = path.join(dir, ".git");
    try {
        const stat = lstatSync(dotGit);
        let gitDir: string;
        let commonDir: string;
        if (stat.isDirectory()) {
            gitDir = commonDir = dotGit;
        } else if (stat.isFile() && stat.size <= 4096) {
            const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
            if (pointer === null) return undefined;
            gitDir = commonDir = path.resolve(dir, pointer[1] as string);
            try {
                const common = readFileSync(path.join(gitDir, "commondir"), "utf8").trim();
                if (common !== "") commonDir = path.resolve(gitDir, common);
            } catch {
                // A submodule or a plain gitdir file: the folder is its own common directory.
            }
        } else {
            return undefined;
        }
        const realCommon = realpathSync(commonDir);
        if (!statSync(path.join(realCommon, "HEAD")).isFile()) return undefined;
        return { gitDir: realpathSync(gitDir), commonDir: realCommon };
    } catch {
        return undefined;
    }
}

type Location = GitDirs | "unknown" | "none";

/** A git directory itself (a bare repository): git finds it without a `.git`. */
function isGitDirectory(dir: string): boolean {
    try {
        return statSync(path.join(dir, "HEAD")).isFile() && statSync(path.join(dir, "objects")).isDirectory();
    } catch {
        return false;
    }
}

/** Where git would find the repository from `cwd`, the way its discovery walks up. "unknown" is a `.git` we cannot read. */
function locate(cwd: string): Location {
    let dir = path.resolve(cwd);
    for (;;) {
        let hasDotGit = false;
        try {
            lstatSync(path.join(dir, ".git"));
            hasDotGit = true;
        } catch {
            // None here.
        }
        if (hasDotGit) return gitDirsOf(dir) ?? "unknown";
        if (isGitDirectory(dir)) return { gitDir: dir, commonDir: dir };
        const parent = path.dirname(dir);
        if (parent === dir) return "none";
        dir = parent;
    }
}

function stamp(file: string): string {
    try {
        const stat: BigIntStats = statSync(file, { bigint: true });
        return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    } catch {
        return "-";
    }
}

interface Known {
    stamp: string;
    refusal: string | undefined;
}
const known = new Map<string, Known>();
const MAX_KNOWN = 200;

/** Forgets what was checked. For tests. */
export function forgetCheckedConfigs(): void {
    known.clear();
}

/**
 * The one-line refusal when the repository git would use from `cwd` has a local key that runs a program or redirects a
 * remote, else undefined. That includes outside any repository, and when `list` cannot read the configuration: the
 * real call then fails for the same reason. `list` returns the output of
 * `git config --list --null --show-origin --show-scope`.
 */
export function gitConfigRefusal(cwd: string, list: (cwd: string) => string | undefined): string | undefined {
    const where = locate(cwd);
    if (where === "none") return undefined;
    // The stamp is taken before the configuration is read, so an edit during the read changes it and the next call
    // looks again.
    const key = where === "unknown" ? undefined : `${where.commonDir}\0${where.gitDir}`;
    const now =
        where === "unknown"
            ? undefined
            : `${stamp(path.join(where.commonDir, "config"))}|${stamp(path.join(where.gitDir, "config.worktree"))}`;
    if (key !== undefined && now !== undefined) {
        const cached = known.get(key);
        if (cached?.stamp === now) return cached.refusal;
    }
    const listing = list(cwd);
    if (listing === undefined) return undefined;
    const refusal = refusalFromList(listing, cwd);
    if (key !== undefined && now !== undefined) {
        if (known.size >= MAX_KNOWN) known.clear();
        known.set(key, { stamp: now, refusal });
    }
    return refusal;
}
