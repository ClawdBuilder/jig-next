// Filesystem rules for the OS sandbox: default read-only root, validated writable roots, ancestor binds to stop
// rename-the-parent bypasses, expanded secret hiding, worktree `.git` file protection, and `RUNS_LATER`-derived
// absent-guarded paths. Never modifies `packages/policy/src/protected-defaults.ts`.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import type { Dirent } from "node:fs";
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
import type { SandboxRules, SandboxRulesInput } from "./types.ts";

/** Additional sensitive paths hidden inside the OS sandbox (outside `protected-defaults.ts`, which stays untouched).
 *  Prefer owning directories where possible so host atomic-rename refreshes cannot detach a file-level bind. */
export const SANDBOX_HIDDEN_HOME: readonly string[] = Object.freeze([
    // Keyrings & desktop/browser credential stores
    ".local/share/keyrings",
    ".mozilla",
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".config/microsoft-edge",
    "snap/firefox",
    ".config/Code/User/globalStorage",
    ".vscode-server/data/User/globalStorage",
    // macOS browser/editor/cookie stores
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Firefox",
    "Library/Application Support/Code",
    "Library/Cookies",
    // The person's keychain files (encrypted, but no command needs them: tools reach the keychain through securityd)
    "Library/Keychains",
    // Shell history (holds pasted tokens) & Atuin DB
    ".bash_history",
    ".zsh_history",
    ".local/share/fish/fish_history",
    ".local/share/atuin",
    // Other coding agents' credentials
    ".claude/.credentials.json",
    ".codex/auth.json",
    ".gemini/oauth_creds.json",
    // Package, cloud, secret-manager & API CLI credentials
    ".cargo/credentials.toml",
    ".terraform.d/credentials.tfrc.json",
    ".vault-token",
    ".config/rclone",
    ".s3cfg",
    ".boto",
    ".oci",
    ".config/doctl",
    ".config/op",
    ".config/sops",
    ".m2/settings.xml",
    ".gradle/gradle.properties",
    ".yarnrc.yml",
    ".config/Postman",
    ".wrangler",
    ".netlify",
    ".config/hub",
    // Owning directory for `.docker/config.json` (avoids lazy detach on `docker login` atomic rename)
    ".docker",
]);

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

/** Resolves symlinks when the path exists, or resolves the deepest existing ancestor for an absent path. */
export function canonicalPath(target: string): string {
    const resolved = path.resolve(target);
    try {
        return realpathSync(resolved);
    } catch {
        const parent = path.dirname(resolved);
        if (parent === resolved) return resolved;
        return path.join(canonicalPath(parent), path.basename(resolved));
    }
}

/** True when `child` equals `parent` or sits strictly inside `parent`. */
export function isInsideOrEqual(child: string, parent: string): boolean {
    const rel = path.relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export interface GitDirs {
    readonly repoRoot: string;
    readonly gitDir: string;
    readonly commonDir: string;
    readonly dotGitIsFile: boolean;
}

/** Finds `.git` at or above `folder` (stopping before `home` or `/`) without spawning `git`. */
export function findGitDirs(folder: string, home: string): GitDirs | undefined {
    let cur = canonicalPath(folder);
    const realHome = home === "" ? "" : canonicalPath(home);
    while (true) {
        if (cur === "/" || (realHome !== "" && cur === realHome)) return undefined;
        const dotGit = path.join(cur, ".git");
        try {
            const stat = lstatSync(dotGit);
            if (stat.isDirectory()) {
                return { repoRoot: cur, gitDir: dotGit, commonDir: dotGit, dotGitIsFile: false };
            }
            if (stat.isFile()) {
                const raw = readFileSync(dotGit, "utf8");
                const match = /^gitdir:\s*(.+)$/m.exec(raw);
                if (match?.[1] === undefined) return undefined;
                const gitDir = canonicalPath(path.resolve(cur, match[1].trim()));
                const commonFile = path.join(gitDir, "commondir");
                let commonDir = gitDir;
                if (existsSync(commonFile)) {
                    const relCommon = readFileSync(commonFile, "utf8").trim();
                    if (relCommon !== "") commonDir = canonicalPath(path.resolve(gitDir, relCommon));
                }
                return { repoRoot: cur, gitDir, commonDir, dotGitIsFile: true };
            }
        } catch {
            // No `.git` here; walk up.
        }
        const up = path.dirname(cur);
        if (up === cur) return undefined;
        cur = up;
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

/** Scans a writable root (up to depth 2) for existing `.git` dirs/files to establish the pre-command baseline. */
export function findExistingGitEntries(roots: readonly string[]): string[] {
    const found = new Set<string>();
    const walk = (folder: string, depth: number): void => {
        let entries: Dirent[];
        try {
            entries = readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(folder, entry.name);
            if (entry.name === ".git") {
                found.add(full);
                continue;
            }
            if (depth < 2 && entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
                walk(full, depth + 1);
            }
        }
    };
    for (const root of roots) walk(root, 0);
    return [...found].sort();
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

/** Guarded paths for a single git directory (works for both standard `.git` and worktree gitdir/commondir). */
function gitGuardedPaths(git: GitDirs): string[] {
    const paths = [
        path.join(git.gitDir, "hooks"),
        path.join(git.gitDir, "config"),
        path.join(git.gitDir, "config.worktree"),
        path.join(git.gitDir, "info", "attributes"),
        path.join(git.commonDir, "hooks"),
        path.join(git.commonDir, "config"),
        path.join(git.commonDir, "info", "attributes"),
    ];
    if (git.dotGitIsFile) {
        paths.push(
            path.join(git.repoRoot, ".git"),
            path.join(git.gitDir, "commondir"),
            path.join(git.gitDir, "gitdir"),
        );
    }
    // Also guard submodule gitdirs under `<commonDir>/modules/*/{config,hooks}` if present.
    const modulesDir = path.join(git.commonDir, "modules");
    try {
        for (const entry of readdirSync(modulesDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const mod = path.join(modulesDir, entry.name);
            paths.push(path.join(mod, "hooks"), path.join(mod, "config"));
        }
    } catch {
        // No submodules.
    }
    return paths;
}

/** Collects all guarded paths that fall inside any writable root, derived from `RUNS_LATER` + policy + git. */
function collectGuardedInsideRoots(
    writableRoots: readonly string[],
    protectedList: readonly ProtectedPath[],
    gitDirsList: readonly GitDirs[],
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
        const folders = [root, ...projectFoldersBelowHome(root, home, platform)];
        for (const item of runsLaterPaths("project", { home, folders, platform })) add(item.path);
        for (const item of runsLaterPaths("repository", { home, folders: [root], platform })) add(item.path);
    }
    for (const git of gitDirsList) {
        for (const p of gitGuardedPaths(git)) add(p);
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

function addGitWorktreeRoots(
    root: string,
    home: string,
    realHome: string,
    allSecrets: readonly string[],
    forbiddenContainers: readonly string[],
    platform: NodeJS.Platform,
    rawWritable: string[],
    gitDirsList: GitDirs[],
): void {
    const git = findGitDirs(root, home);
    if (git === undefined) return;
    gitDirsList.push(git);
    for (const dir of [git.gitDir, git.commonDir]) {
        if (isInsideOrEqual(dir, root)) continue;
        if (rootFloorProblem(dir, realHome, allSecrets, forbiddenContainers, platform) === undefined) {
            rawWritable.push(dir);
        }
    }
}

function collectWritableRoots(
    input: SandboxRulesInput,
    realHome: string,
    allSecrets: readonly string[],
    forbiddenContainers: readonly string[],
    platform: NodeJS.Platform,
): { writableRoots: string[]; gitDirsList: GitDirs[]; rootProblems: string[]; warnings: string[] } {
    const rootProblems: string[] = [];
    const warnings: string[] = [];
    const rawWritable: string[] = [];
    const gitDirsList: GitDirs[] = [];
    if (input.roleReadOnly === true) {
        return { writableRoots: [], gitDirsList, rootProblems, warnings };
    }

    const sessionProblem = rootFloorProblem(input.sessionRoot, realHome, allSecrets, forbiddenContainers, platform);
    if (sessionProblem !== undefined) {
        rootProblems.push(`session folder cannot be sandboxed as writable: ${sessionProblem}`);
    } else {
        const realSession = canonicalPath(input.sessionRoot);
        rawWritable.push(realSession);
        addGitWorktreeRoots(
            realSession,
            input.home,
            realHome,
            allSecrets,
            forbiddenContainers,
            platform,
            rawWritable,
            gitDirsList,
        );
    }

    for (const extra of input.extraWritableRoots ?? []) {
        const problem = rootFloorProblem(extra, realHome, allSecrets, forbiddenContainers, platform);
        if (problem !== undefined) {
            warnings.push(`ignored writableRoot ${extra}: ${problem}`);
            continue;
        }
        const realExtra = canonicalPath(extra);
        rawWritable.push(realExtra);
        addGitWorktreeRoots(
            realExtra,
            input.home,
            realHome,
            allSecrets,
            forbiddenContainers,
            platform,
            rawWritable,
            gitDirsList,
        );
    }

    for (const allow of input.config.sandbox.allowWrite) {
        const expanded = expandProtected(allow, input.home, platform);
        if (expanded === undefined) continue;
        const problem = rootFloorProblem(expanded, realHome, allSecrets, forbiddenContainers, platform);
        if (problem !== undefined) {
            warnings.push(`ignored sandbox.allowWrite "${allow}": ${problem}`);
            continue;
        }
        if (existsSync(expanded)) rawWritable.push(canonicalPath(expanded));
    }

    return { writableRoots: dedupeRoots(rawWritable), gitDirsList, rootProblems, warnings };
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

/** Builds the complete, floor-checked filesystem rules for a sandboxed command. */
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

    const { writableRoots, gitDirsList, rootProblems, warnings } = collectWritableRoots(
        input,
        realHome,
        allSecrets,
        forbiddenContainers,
        platform,
    );
    const allGuarded = collectGuardedInsideRoots(writableRoots, allProtected, gitDirsList, input.home, platform);
    const { existingGuarded, absentGuarded, symlinkGuarded } = partitionGuarded(allGuarded);
    const ancestorBinds = ancestorBindsFor(writableRoots, existingGuarded);
    const knownGitEntries = findExistingGitEntries(writableRoots);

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
        knownGitEntries,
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
