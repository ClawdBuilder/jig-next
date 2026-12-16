// Setting up or removing one detected agent from the workbench: a preview of the exact changes `jig setup <agent>`
// would make in the chosen profile and in `agents.<agent>.configDir`, then an apply bound to that review by a
// single-use token.
//
// What keeps it safe:
//   - the token lasts five minutes, once, and is bound to the profile folder, the jig.json text and digests of every
//     target file, so edits between review and apply are refused;
//   - the adapter's setup or removal runs before jig.json is saved, so a failed setup never points jig.json at a
//     profile that was not set up;
//   - jig.json is looked at as hostile (no symlink, plain file, this user, at most 1 MiB), the old file is copied to
//     settings-history first, and the result must load cleanly, locks included;
//   - profile folders must be absolute or `~/`, outside Jig's config and state folders, plain and this user's;
//   - a company lock on `agents`, `agents.<agent>` or its configDir refuses a change.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import {
    configuredAgentConfigDir,
    createPrivateFile,
    describeProblem,
    loadPolicyConfig,
    privateDirIn,
    replacePrivateFile,
    settingsRecord,
    writeRecord,
} from "@clawdbuilder/jig-policy";
import type { SetupChange, SetupManifest } from "@clawdbuilder/jig-protocol";
import type {
    UiSetupChange,
    UiSetupController,
    UiSetupNextSteps,
    UiSetupPreview,
    UiSetupProfile,
    UiSetupRequest,
    UiSetupResult,
} from "@clawdbuilder/jig-ui";
import {
    agentProfileMeta,
    checkProfileDir,
    configDirForJig,
    ensureProfileDir,
    nextStepsForAgent,
    tildeOrPath,
} from "./agent-profiles.ts";
import type { CliContext } from "./context.ts";
import { messageOf } from "./errors.ts";
import { shellWord } from "./shell-word.ts";
import { unifiedDiff } from "./ui-connection-diff.ts";
import {
    copyOld,
    digestOf,
    editJigText,
    fileDigest,
    readOwn,
    removeJigConfigDir,
    shownText,
} from "./ui-setup-files.ts";

/** How long a preview may be applied after. */
export const TOKEN_LIFETIME_MS = 5 * 60_000;
const MAX_PENDING = 8;

interface Pending {
    agent: string;
    action: "install" | "remove";
    profile: UiSetupProfile;
    profileDir: string;
    jigBefore: string | undefined;
    jigText: string | undefined;
    jigAfter: string | undefined;
    jigChanged: boolean;
    previousConfigDir: string | undefined;
    changes: SetupChange[];
    manifest?: SetupManifest;
    targetDigests: Record<string, string>;
    expires: number;
}

export interface SetupControllerOptions {
    /** Called after a reviewed setup was applied, so that a cached view of the agents can be dropped. */
    onApplied?: () => void;
}

/** The adapter's redundant jig.json creation change, which the workbench's own save replaces. */
function isJigConfig(change: SetupChange, file: string): boolean {
    const data = change.data as { type?: unknown } | undefined;
    return (
        change.target === file &&
        (data?.type === "jig-config" || change.summary === "Create jig.json with the defaults")
    );
}

export function createAgentSetupController(ctx: CliContext, options: SetupControllerOptions = {}): UiSetupController {
    const file = ctx.configFile.file;
    const session = `ui-${randomUUID()}`;
    const pending = new Map<string, Pending>();

    const prune = (): void => {
        const now = ctx.now().getTime();
        for (const [token, one] of pending) if (one.expires <= now) pending.delete(token);
        while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
    };

    const nextSteps = (
        agent: string,
        action: "install" | "remove",
        profile: UiSetupProfile,
        profileDir: string,
    ): UiSetupNextSteps | undefined => {
        if (action !== "install" || profileDir === "") return undefined;
        const registered = ctx.adapters.find((one) => one.adapter.name === agent);
        return nextStepsForAgent(registered, agent, profile, profileDir, ctx.home);
    };

    return {
        async preview(request: UiSetupRequest): Promise<UiSetupPreview> {
            const agent = request.agent;
            const action = request.action ?? "install";
            const profile = request.profile;
            const problems: string[] = [];
            const warnings: string[] = [];
            const add = (problem: string): void => {
                if (problem !== "" && !problems.includes(problem)) problems.push(problem);
            };
            const registered = ctx.adapters.find((one) => one.adapter.name === agent);
            const meta = agentProfileMeta(ctx.env, ctx.home, agent);
            const base: UiSetupPreview = {
                agent,
                action,
                profile,
                profileDir: "",
                envVar: meta?.envVar ?? "",
                changes: [],
                jigConfigFile: file,
                warnings,
                problems,
            };
            if (registered === undefined) add(`Unknown agent "${agent}".`);
            if (meta === undefined) add(`Agent "${agent}" has no profile folders.`);
            if (registered === undefined || meta === undefined) return base;

            const read = readOwn(file);
            if ("problem" in read) {
                add(read.problem);
                return base;
            }
            const jig = loadPolicyConfig({ file, ...(read.text === undefined ? {} : { text: read.text }) });
            for (const problem of jig.problems) add(describeProblem(problem));

            const previousConfigDir = configuredAgentConfigDir(jig, agent, ctx.home);
            // Resolve and check the profile folder: a removal targets the saved one when there is one.
            let profileDir = "";
            if (action === "remove" && previousConfigDir !== undefined) {
                const checked = checkProfileDir(previousConfigDir, ctx);
                if ("problem" in checked) add(checked.problem);
                else profileDir = checked.dir;
            } else if (profile === "usual") {
                if (request.dir !== undefined) add("A folder can only be given for a separate profile.");
                else profileDir = meta.usualDir;
            } else {
                const typed = request.dir === undefined || request.dir.trim() === "" ? meta.separateDir : request.dir;
                const checked = checkProfileDir(typed, ctx);
                if ("problem" in checked) add(checked.problem);
                else profileDir = checked.dir;
            }
            if (profileDir !== "") base.profileDir = profileDir;
            const manifest =
                action === "remove" && registered.readManifest !== undefined
                    ? registered.readManifest(ctx.stateDir)
                    : undefined;

            let jigText: string | undefined;
            let jigChanged = false;
            let jigDiff: string | undefined;
            let jigValue: string | undefined;
            let jigRemove = false;
            if (profileDir !== "") {
                if (action === "install") {
                    jigValue = configDirForJig(profileDir, ctx.home);
                    const edit = editJigText(read.text, agent, jigValue);
                    if (edit.problem !== undefined) add(edit.problem);
                    else {
                        jigText = edit.text;
                        jigChanged = jigText !== read.text;
                    }
                } else {
                    const edit = removeJigConfigDir(read.text, agent);
                    if (edit.problem !== undefined) add(edit.problem);
                    else if (edit.text !== undefined) {
                        jigText = edit.text;
                        jigChanged = jigText !== read.text;
                        jigRemove = jigChanged;
                    }
                }
                if (jigChanged && jigText !== undefined) {
                    const checked = loadPolicyConfig({ file, text: jigText });
                    for (const problem of checked.problems) add(describeProblem(problem));
                    const diff = unifiedDiff(
                        shownText(read.text),
                        shownText(jigText) ?? "",
                        "jig.json (now)",
                        "jig.json (after setup)",
                    );
                    if (diff !== "") jigDiff = diff;
                }
            }

            let adapterChanges: SetupChange[] = [];
            if (action === "install" && profileDir !== "") {
                try {
                    adapterChanges = await registered.adapter.planSetup({
                        env: ctx.env,
                        cwd: ctx.cwd,
                        configDir: ctx.configDir,
                        stateDir: ctx.stateDir,
                        dryRun: true,
                        profileDir,
                    });
                } catch (error) {
                    add(messageOf(error));
                }
            } else if (action === "remove") {
                if (manifest === undefined) warnings.push(`Nothing to remove: no setup is recorded for ${agent}.`);
                else adapterChanges = [...manifest.changes];
            }

            const changes: UiSetupChange[] = adapterChanges.map(({ kind, target, summary }) => ({
                kind,
                target,
                summary,
            }));
            const jigSummary =
                action === "remove"
                    ? `Forget ${agent} profile in jig.json`
                    : `Remember ${agent} profile (${tildeOrPath(profileDir, ctx.home)}) in jig.json`;
            const jigConfigChange =
                jigChanged && profileDir !== ""
                    ? {
                          kind: read.text === undefined && action === "install" ? "write" : "merge",
                          summary: jigSummary,
                          key: `agents.${agent}.configDir`,
                          file,
                          ...(jigValue === undefined ? {} : { value: jigValue }),
                          ...(jigRemove ? { remove: true } : {}),
                          ...(jigDiff === undefined ? {} : { diff: jigDiff }),
                      }
                    : undefined;

            const steps = problems.length === 0 ? nextSteps(agent, action, profile, profileDir) : undefined;
            const answer: UiSetupPreview = {
                ...base,
                changes,
                ...(jigConfigChange === undefined ? {} : { jigConfigChange }),
                ...(steps === undefined ? {} : { nextSteps: steps }),
            };
            if (problems.length > 0) return answer;
            if (!jigChanged && changes.length === 0) return answer;
            prune();
            const token = randomBytes(24).toString("base64url");
            const applyChanges =
                action === "install" ? adapterChanges.filter((change) => !isJigConfig(change, file)) : adapterChanges;
            const targetDigests: Record<string, string> = {};
            for (const change of applyChanges) {
                if (!Object.hasOwn(targetDigests, change.target)) {
                    targetDigests[change.target] = fileDigest(change.target);
                }
            }
            pending.set(token, {
                agent,
                action,
                profile,
                profileDir,
                jigBefore: read.text === undefined ? undefined : digestOf(read.text),
                jigText: jigChanged ? jigText : undefined,
                jigAfter: jigChanged && jigText !== undefined ? digestOf(jigText) : undefined,
                jigChanged,
                previousConfigDir,
                changes: applyChanges,
                ...(manifest === undefined ? {} : { manifest }),
                targetDigests,
                expires: ctx.now().getTime() + TOKEN_LIFETIME_MS,
            });
            return { ...answer, token };
        },

        async apply(rawToken: string): Promise<UiSetupResult> {
            const refuse = (status: 400 | 403 | 409 | 410 | 500, message: string): UiSetupResult => ({
                ok: false,
                status,
                message,
            });
            // Single use: it is gone whatever comes next, so a refused apply asks for a new review.
            const token = typeof rawToken === "string" ? rawToken : "";
            const one = pending.get(token);
            if (token !== "") pending.delete(token);
            if (one === undefined || one.expires <= ctx.now().getTime()) {
                return refuse(410, "This review has expired or was already used. Review the setup again.");
            }
            const read = readOwn(file);
            if ("problem" in read) return refuse(403, read.problem);
            const now = read.text === undefined ? undefined : digestOf(read.text);
            if (now !== one.jigBefore) {
                return refuse(
                    409,
                    "jig.json changed since you reviewed this setup. Nothing was changed. Review it again.",
                );
            }
            if (one.jigChanged && one.jigText !== undefined) {
                const checked = loadPolicyConfig({ file, text: one.jigText });
                if (checked.problems.length > 0) {
                    const said = checked.problems.slice(0, 3).map(describeProblem).join(" ");
                    return refuse(409, `The settings would not load cleanly, so nothing was changed. ${said}`);
                }
            }
            const folderCheck = checkProfileDir(one.profileDir, ctx);
            if ("problem" in folderCheck) return refuse(403, folderCheck.problem);
            for (const [target, before] of Object.entries(one.targetDigests)) {
                if (fileDigest(target) !== before) {
                    return refuse(
                        409,
                        "A file this setup changes was edited since you reviewed it. Nothing was changed. Review it again.",
                    );
                }
            }

            if (one.action === "install" && one.profileDir !== "") {
                try {
                    ensureProfileDir(one.profileDir);
                } catch {
                    return refuse(500, "The profile folder could not be made. Nothing was changed.");
                }
            }

            // Run the adapter's setup or removal before saving jig.json, so a failed setup never points jig.json at it.
            const found = ctx.adapters.find((candidate) => candidate.adapter.name === one.agent);
            let adapterRan = false;
            if (one.action === "remove") {
                if (one.manifest !== undefined) {
                    if (found === undefined)
                        return refuse(500, "The agent is no longer available. Check `jig doctor`.");
                    try {
                        await found.adapter.removeSetup(one.manifest);
                        adapterRan = true;
                    } catch {
                        return refuse(
                            500,
                            "The setup could not be removed, and jig.json was not changed. Check `jig doctor` before trying again.",
                        );
                    }
                }
            } else if (one.changes.length > 0) {
                if (found === undefined) return refuse(500, "The agent is no longer available. Check `jig doctor`.");
                try {
                    await found.adapter.applySetup(one.changes);
                    adapterRan = true;
                } catch {
                    return refuse(
                        500,
                        "The setup could not be applied, and jig.json was not changed. Check `jig doctor` before trying again.",
                    );
                }
            }

            let history: string | undefined;
            let message =
                one.action === "remove"
                    ? `Setup removed for ${one.agent} in ${tildeOrPath(one.profileDir, ctx.home)}.`
                    : `Setup applied for ${one.agent} in ${tildeOrPath(one.profileDir, ctx.home)}.`;
            if (one.jigChanged && one.jigText !== undefined) {
                try {
                    if (read.text !== undefined) {
                        const folder = privateDirIn(ctx.stateDir, "settings-history");
                        history = copyOld(folder, read.text, ctx.now());
                        replacePrivateFile(file, one.jigText);
                    } else {
                        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
                        createPrivateFile(file, one.jigText);
                    }
                } catch {
                    const shown = tildeOrPath(one.profileDir, ctx.home);
                    if (one.action === "remove") {
                        return refuse(
                            500,
                            `Setup removed in ${shown}, but jig.json was not changed. Remove agents.${one.agent}.configDir from ${file} by hand.`,
                        );
                    }
                    const command = `jig setup ${one.agent} --profile ${shellWord(shown)}`;
                    return refuse(
                        500,
                        `Setup applied in ${shown}, but jig.json was not changed. Finish with \`${command}\`.`,
                    );
                }
                try {
                    const at = ctx.now();
                    writeRecord(
                        settingsRecord(
                            {
                                session,
                                file,
                                sections: ["agents"],
                                action:
                                    one.action === "remove"
                                        ? "remove"
                                        : one.previousConfigDir === undefined
                                          ? "add"
                                          : "edit",
                                connection: `agent:${one.agent}`,
                                proof: "session",
                                ...(one.jigBefore === undefined ? {} : { before: one.jigBefore }),
                                after: one.jigAfter as string,
                                agent: "jig-ui",
                            },
                            at,
                            ctx.env,
                        ),
                        at,
                        ctx.env,
                        ctx.stateDir,
                    );
                } catch {
                    message += " The record of this change could not be written.";
                }
            }
            if (adapterRan || one.jigChanged) options.onApplied?.();
            const steps = nextSteps(one.agent, one.action, one.profile, one.profileDir);
            return {
                ok: true,
                agent: one.agent,
                action: one.action,
                profile: one.profile,
                profileDir: one.profileDir,
                message,
                ...(history === undefined ? {} : { history }),
                ...(steps === undefined ? {} : { nextSteps: steps }),
            };
        },
    };
}
