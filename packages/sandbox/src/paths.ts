// Filesystem rules for the OS sandbox: default read-only root, validated writable roots, ancestor binds to stop
// rename-the-parent bypasses, expanded secret hiding, worktree `.git` file protection, and `RUNS_LATER`-derived
// absent-guarded paths. Never modifies `packages/policy/src/protected-defaults.ts`.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
    collectSecretReferences,
    coversHome,
    defaultProtectedPaths,
    earlyStateSecretFolders,
    expandProtected,
    mergeProtected,
    projectFoldersBelowHome,
    runsLaterPaths,
    secretEntry,
} from "@clawdbuilder/jig-policy";
import type { ProtectedPath } from "@clawdbuilder/jig-policy";
import {
    canonicalPath,
    discoverGitRepos,
    findGitDirs,
    gitGuardedPaths,
    isGitMetadataDir,
    isInsideOrEqual,
    worktreeGuardedPaths,
} from "./git-discovery.ts";
import type { GitDirs, GitDiscovery } from "./git-discovery.ts";
import { SANDBOX_HIDDEN_HOME } from "./hidden-home.ts";
import type { SandboxRules, SandboxRulesInput } from "./types.ts";

export { canonicalPath, findExistingGitEntries, findGitDirs, isInsideOrEqual } from "./git-discovery.ts";
export type { GitDirs } from "./git-discovery.ts";
export { SANDBOX_HIDDEN_HOME } from "./hidden-home.ts";

/** Detects WSL2 on Linux without running external programs. */
export function detectWsl(platform: NodeJS.Platform = process.platform): boolean {
    if (platform !== "linux") return false;
    if (existsSync("/proc/sys/fs/binfmt_misc/WSLInterop")) return true;
    try {
        return readFileSync("/proc/version", "utf8").toLowerCase().includes("microsoft");
    } catch {
        return false;
    }
}

/** Lists mounted Windows user folders on WSL (`/mnt/<drive>/Users`) so they are hidden. */
export function wslDriveUserDirs(): string[] {
    try {
        const out: string[] = [];
        for (const entry of readdirSync("/mnt", { withFileTypes: true })) {
            if (!/^[a-z]$/i.test(entry.name)) continue;
            const users = path.join("/mnt", entry.name, "Users");
            if (existsSync(users)) out.push(users);
        }
        return out;
    } catch {
        return [];
    }
}

/** Extra `ProtectedPath` entries added by `packages/sandbox` (never mutating `protected-defaults.ts`). */
export function sandboxSecretPaths(home: string, wsl: boolean, platform: NodeJS.Platform): ProtectedPath[] {
    const out: ProtectedPath[] = [];
    if (home !== "") {
        for (const rel of SANDBOX_HIDDEN_HOME) {
            out.push(secretEntry(path.join(home, ...rel.split("/")), "hidden by Jig sandbox", home, platform));
        }
    }
    if (wsl) {
        for (const usersDir of wslDriveUserDirs()) {
            out.push(secretEntry(usersDir, "Windows user profiles on WSL", home, platform));
        }
    }
    return out;
}

/** Expands secret references (`file:`, `pass:`) from `sections` and `sectionDefaults`. */
function referencedSecretPaths(input: SandboxRulesInput): ProtectedPath[] {
    const { config, home, env } = input;
    const platform = input.platform ?? process.platform;
    const refs = collectSecretReferences([config.sections, config.sectionDefaults]);
    const out: ProtectedPath[] = [];
    const add = (raw: string | undefined, note: string) => {
        if (raw === undefined || raw === "") return;
        const expanded = expandProtected(raw, home, platform);
        if (expanded === undefined || coversHome(expanded, home, platform)) return;
        out.push(secretEntry(expanded, note, home, platform));
    };
    if (refs.pass) {
        add(config.secrets.pass.storeDir ?? env.PASSWORD_STORE_DIR ?? "~/.password-store", "pass store");
        add(config.secrets.pass.gnupgHome ?? env.GNUPGHOME ?? "~/.gnupg", "GnuPG home for pass");
    }
    for (const file of refs.files) add(file, "referenced secret file");
    return out;
}

/** Checks whether a candidate writable root violates the sandbox floor. Returns the reason or undefined. */
function rootFloorProblem(
    candidate: string,
    realHome: string,
    secrets: readonly string[],
    forbiddenContainers: readonly string[],
    platform: NodeJS.Platform,
): string | undefined {
    const real = canonicalPath(candidate);
    if (real === "/" || coversHome(real, realHome, platform)) {
        return `${candidate} covers the filesystem root or home folder`;
    }
    for (const secret of secrets) {
        if (isInsideOrEqual(real, secret) || isInsideOrEqual(secret, real)) {
            return `${candidate} overlaps secret path ${secret}`;
        }
    }
    for (const forbidden of forbiddenContainers) {
        if (forbidden === "") continue;
        const realForbidden = canonicalPath(forbidden);
        if (isInsideOrEqual(realForbidden, real) || isInsideOrEqual(real, realForbidden)) {
            return `${candidate} overlaps Jig or agent configuration/state folder ${realForbidden}`;
        }
    }
    return undefined;
}

/** Adds external gitDir/commonDir writable roots for one explicit root (worktree commit support). */
function addGitWorktreeRoots(
    root: string,
    home: string,
    realHome: string,
    allSecrets: readonly string[],
    forbiddenContainers: readonly string[],
    platform: NodeJS.Platform,
    rawWritable: string[],
): void {
    const git = findGitDirs(root, home);
    if (git === undefined) return;
    for (const dir of [git.gitDir, git.commonDir]) {
        if (isInsideOrEqual(dir, root)) continue;
        if (rootFloorProblem(dir, realHome, allSecrets, forbiddenContainers, platform) === undefined) {
            rawWritable.push(dir);
        }
    }
}

/** Collects all guarded paths that fall inside any writable root, derived from `RUNS_LATER` + policy + git. */
function collectGuardedInsideRoots(
    writableRoots: readonly string[],
    protectedList: readonly ProtectedPath[],
    discovery: GitDiscovery,
    sessionGit: GitDirs | undefined,
    home: string,
    platform: NodeJS.Platform,
): string[] {
    const candidates = new Set<string>();
    const add = (p: string) => {
        const resolved = path.resolve(p);
        if (writableRoots.some((root) => isInsideOrEqual(resolved, root))) candidates.add(resolved);
    };
    for (const entry of protectedList) {
        if (entry.kind === "guarded") add(entry.path);
    }
    for (const root of writableRoots) {
        // Never expand project/repository RUNS_LATER paths inside a `.git`/worktree metadata directory.
        if (isGitMetadataDir(root)) continue;
        const folders = [root, ...projectFoldersBelowHome(root, home, platform)];
        for (const item of runsLaterPaths("project", { home, folders, platform })) add(item.path);
        for (const item of runsLaterPaths("repository", { home, folders: [root], platform })) add(item.path);
    }
    for (const git of discovery.gitDirs) {
        const isSessionWorktree = sessionGit?.dotGitIsFile === true && git.gitDir === sessionGit.gitDir;
        for (const p of gitGuardedPaths(git, isSessionWorktree)) add(p);
    }
    for (const worktreeDir of discovery.knownWorktreeGitDirs) {
        for (const p of worktreeGuardedPaths(worktreeDir)) add(p);
    }
    return [...candidates].sort();
}

/** Every existing ancestor directory strictly between a writable root and an existing guarded path. */
function ancestorBindsFor(writableRoots: readonly string[], existingGuarded: readonly string[]): string[] {
    const ancestors = new Set<string>();
    for (const guarded of existingGuarded) {
        const owning = writableRoots.find((root) => isInsideOrEqual(guarded, root));
        if (owning === undefined) continue;
        let cur = path.dirname(guarded);
        while (cur !== owning && isInsideOrEqual(cur, owning) && cur !== path.dirname(cur)) {
            try {
                if (lstatSync(cur).isDirectory()) ancestors.add(cur);
            } catch {
                // Skip missing ancestor.
            }
            cur = path.dirname(cur);
        }
    }
    return [...ancestors].sort((a, b) => a.length - b.length);
}

/** Shallowest-first deduplicated list of paths (removes children already covered by an ancestor). */
function dedupeRoots(roots: readonly string[]): string[] {
    const sorted = [...new Set(roots.map(canonicalPath))].sort((a, b) => a.length - b.length);
    const out: string[] = [];
    for (const candidate of sorted) {
        if (out.some((parent) => isInsideOrEqual(candidate, parent))) continue;
        out.push(candidate);
    }
    return out;
}

function collectSecrets(allProtected: readonly ProtectedPath[]): {
    allSecrets: string[];
    secretDirs: string[];
    secretFiles: string[];
} {
    const allSecretSet = new Set<string>();
    const secretDirs: string[] = [];
    const secretFiles: string[] = [];
    for (const entry of allProtected) {
        if (entry.kind !== "secret") continue;
        const resolved = path.resolve(entry.path);
        const real = canonicalPath(resolved);
        allSecretSet.add(resolved);
        allSecretSet.add(real);
        for (const target of new Set([resolved, real])) {
            try {
                const st = lstatSync(target);
                if (st.isSymbolicLink()) continue;
                if (st.isDirectory()) secretDirs.push(target);
                else secretFiles.push(target);
            } catch {
                // Absent secrets under RO `/` cannot be read or created anyway.
            }
        }
    }
    return {
        allSecrets: [...allSecretSet].sort(),
        secretDirs: [...new Set(secretDirs)].sort(),
        secretFiles: [...new Set(secretFiles)].sort(),
    };
}

function collectWritableRoots(
    input: SandboxRulesInput,
    realHome: string,
    allSecrets: readonly string[],
    forbiddenContainers: readonly string[],
    platform: NodeJS.Platform,
): { writableRoots: string[]; rootProblems: string[]; warnings: string[] } {
    const rootProblems: string[] = [];
    const warnings: string[] = [];
    const rawWritable: string[] = [];
    if (input.roleReadOnly === true) return { writableRoots: [], rootProblems, warnings };

    const addValidated = (candidate: string, real: string): void => {
        rawWritable.push(real);
        addGitWorktreeRoots(real, input.home, realHome, allSecrets, forbiddenContainers, platform, rawWritable);
    };

    const sessionProblem = rootFloorProblem(input.sessionRoot, realHome, allSecrets, forbiddenContainers, platform);
    if (sessionProblem !== undefined) {
        rootProblems.push(`session folder cannot be sandboxed as writable: ${sessionProblem}`);
    } else {
        addValidated(input.sessionRoot, canonicalPath(input.sessionRoot));
    }

    for (const extra of input.extraWritableRoots ?? []) {
        const problem = rootFloorProblem(extra, realHome, allSecrets, forbiddenContainers, platform);
        if (problem !== undefined) {
            warnings.push(`ignored writableRoot ${extra}: ${problem}`);
            continue;
        }
        addValidated(extra, canonicalPath(extra));
    }

    for (const allow of input.config.sandbox.allowWrite) {
        const expanded = expandProtected(allow, input.home, platform);
        if (expanded === undefined) continue;
        const problem = rootFloorProblem(expanded, realHome, allSecrets, forbiddenContainers, platform);
        if (problem !== undefined) {
            warnings.push(`ignored sandbox.allowWrite "${allow}": ${problem}`);
            continue;
        }
        if (existsSync(expanded)) addValidated(expanded, canonicalPath(expanded));
    }

    return { writableRoots: dedupeRoots(rawWritable), rootProblems, warnings };
}

function partitionGuarded(allGuarded: readonly string[]): {
    existingGuarded: string[];
    absentGuarded: string[];
    symlinkGuarded: string[];
} {
    const existingGuarded: string[] = [];
    const absentGuarded: string[] = [];
    const symlinkGuarded: string[] = [];
    for (const guarded of allGuarded) {
        try {
            const st = lstatSync(guarded);
            if (st.isSymbolicLink()) symlinkGuarded.push(guarded);
            else existingGuarded.push(guarded);
        } catch {
            absentGuarded.push(guarded);
        }
    }
    return {
        existingGuarded: [...new Set(existingGuarded)].sort(),
        absentGuarded: [...new Set(absentGuarded)].sort(),
        symlinkGuarded: [...new Set(symlinkGuarded)].sort(),
    };
}

/**
 * Makes the secret state folders that a long-lived process fills later (the daemon's control socket and token, watch
 * state), private, when they are not there yet. bwrap hides a secret folder only if it exists when the sandbox is built
 * (`collectSecrets`), so a command started before the daemon made its folder would see the socket appear. Nothing outside
 * the state folder is made, and whatever is already at one of these paths is left as it is. A folder that cannot be made
 * cannot be made by the daemon either.
 */
export function makeEarlyStateFolders(stateDir: string): void {
    for (const dir of earlyStateSecretFolders(stateDir)) {
        try {
            lstatSync(dir);
            continue;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") continue;
        }
        try {
            mkdirSync(dir, { recursive: true, mode: 0o700 });
        } catch {
            // A read-only or foreign state folder: there is nothing for the daemon to put there either.
        }
    }
}

/** Builds the complete, floor-checked filesystem rules for a sandboxed command. */
export function computeSandboxRules(input: SandboxRulesInput): SandboxRules {
    const platform = input.platform ?? process.platform;
    makeEarlyStateFolders(input.stateDir);
    const wsl = input.wsl ?? detectWsl(platform);
    const realHome = input.home === "" ? "" : canonicalPath(input.home);
    const sessionTmp = canonicalPath(input.sessionTmp);

    const extraSecrets: ProtectedPath[] = [
        ...sandboxSecretPaths(input.home, wsl, platform),
        ...referencedSecretPaths(input),
        ...(input.extraProtectedPaths ?? []),
        ...input.config.sandbox.denyRead.flatMap((raw) => {
            const expanded = expandProtected(raw, input.home, platform);
            return expanded === undefined ? [] : [secretEntry(expanded, "sandbox.denyRead", input.home, platform)];
        }),
    ];
    const extraGuarded: ProtectedPath[] = input.config.sandbox.denyWrite.flatMap((raw) => {
        const expanded = expandProtected(raw, input.home, platform);
        return expanded === undefined
            ? []
            : [
                  {
                      path: expanded,
                      shown: raw,
                      kind: "guarded" as const,
                      source: "personal" as const,
                      note: "sandbox.denyWrite",
                  },
              ];
    });
    const baseProtected = defaultProtectedPaths({
        home: input.home,
        cwd: input.sessionRoot,
        env: input.env,
        stateDir: input.stateDir,
        configDir: input.configDir,
        pass: input.config.secrets.pass,
        extraPaths: [...extraSecrets, ...extraGuarded],
        platform,
    });
    const configuredProtected = (["personal", "company"] as const).flatMap((source) =>
        (["secret", "guarded"] as const).flatMap((kind) =>
            input.config.protectedPaths[source][kind].flatMap((text): ProtectedPath[] => {
                const absolute = expandProtected(text, input.home, platform);
                return absolute === undefined ? [] : [{ path: absolute, shown: text, kind, source }];
            }),
        ),
    );
    const allProtected = mergeProtected(baseProtected, configuredProtected, platform);
    const { allSecrets, secretDirs, secretFiles } = collectSecrets(allProtected);

    const forbiddenContainers = [
        input.configDir,
        input.stateDir,
        ...input.config.files.map((f) => path.dirname(f)),
        ...(input.forbiddenRootContains ?? []),
    ].filter((p) => p !== "");

    const { writableRoots, rootProblems, warnings } = collectWritableRoots(
        input,
        realHome,
        allSecrets,
        forbiddenContainers,
        platform,
    );
    const discovery = discoverGitRepos(writableRoots, input.home);
    const sessionGit = findGitDirs(input.sessionRoot, input.home);
    const allGuarded = collectGuardedInsideRoots(
        writableRoots,
        allProtected,
        discovery,
        sessionGit,
        input.home,
        platform,
    );
    const { existingGuarded, absentGuarded, symlinkGuarded } = partitionGuarded(allGuarded);
    const ancestorBinds = ancestorBindsFor(writableRoots, existingGuarded);

    const rebindCandidates = [
        realHome,
        canonicalPath(input.cwd),
        ...(input.neededReadPaths ?? []).map(canonicalPath),
    ].filter(
        (p) =>
            p !== "" &&
            p !== "/tmp" &&
            isInsideOrEqual(p, "/tmp") &&
            !isInsideOrEqual(p, sessionTmp) &&
            existsSync(p) &&
            !writableRoots.some((root) => isInsideOrEqual(p, root)),
    );

    return {
        platform,
        wsl,
        writableRoots,
        sessionTmp,
        ancestorBinds,
        existingGuarded,
        absentGuarded,
        symlinkGuarded,
        secretDirs,
        secretFiles,
        allSecrets,
        allGuarded,
        knownGitEntries: discovery.knownGitEntries,
        knownCommonDirs: discovery.knownCommonDirs,
        knownWorktreeGitDirs: discovery.knownWorktreeGitDirs,
        rebindReadOnlyUnderTmp: dedupeRoots(rebindCandidates),
        rootProblems,
        warnings,
    };
}

/** Whether a command inside the sandbox may write `targetPath`. Fail-closed: returns `true` on any doubt. */
export function canWritePath(
    rules: SandboxRules,
    targetPath: string,
    everGrantedRoots: ReadonlySet<string> = new Set(),
): boolean {
    try {
        const real = canonicalPath(targetPath);
        if (isInsideOrEqual(real, rules.sessionTmp)) return true;
        const roots = new Set([...rules.writableRoots, ...everGrantedRoots]);
        const inWritable = [...roots].some((root) => isInsideOrEqual(real, root));
        if (!inWritable) return false;
        if (rules.allSecrets.some((s) => isInsideOrEqual(real, s))) return false;
        if (rules.allGuarded.some((g) => isInsideOrEqual(real, g))) return false;
        return true;
    } catch {
        return true;
    }
}
