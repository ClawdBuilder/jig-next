// The workbench's changes to connections: opening a form, previewing a draft as a diff, saving it, and testing it before
// it is saved. This is the one place where the page writes the person's own jig.json, and what keeps that safe is here:
//
//   - A save is proven by the page's own session (the server checked it, and the page's Origin), not by a passkey. Every
//     save records its proof, and the record has a place for a passkey if one is required later.
//   - A save is bound to a preview: a single-use token, good for five minutes, for one draft, one file as it was (its
//     digest) and one text to write (its digest). A hand edit in between, or a link put in the file's place, ends it.
//   - Only the person's own jig.json is written; the old file is copied into the state folder first, where agents' file
//     tools do not reach; the result must load without a problem, locks included, or nothing is written.
//   - What the page is shown never holds a value that is not a secret reference.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
    createPrivateFile,
    describeProblem,
    loadPolicyConfig,
    privateDirIn,
    replacePrivateFile,
    settingsRecord,
    writeRecord,
} from "@clawdbuilder/jig-policy";
import type {
    UiConnectionDraft,
    UiConnectionForm,
    UiConnectionFormQuery,
    UiConnectionPreview,
    UiConnectionTest,
    UiSaveResult,
} from "@clawdbuilder/jig-ui";
import type { CliContext } from "./context.ts";
import { hideValues } from "./json-text.ts";
import { unifiedDiff } from "./ui-connection-diff.ts";
import { applyDraft, parseDraft } from "./ui-connection-draft.ts";
import type { Applied } from "./ui-connection-draft.ts";
import { connectionForm } from "./ui-connection-form.ts";
import { isCredentialPath, isSecretReference } from "./ui-connection-shape.ts";
import { probeWith } from "./ui-connection-test.ts";
import type { ConnectionTestOptions } from "./ui-connection-test.ts";
import { USER_INFO } from "./ui-connections.ts";

/** How long a preview may be saved after. */
export const TOKEN_LIFETIME_MS = 5 * 60_000;
const MAX_PENDING = 8;
/** A settings file larger than this is not one a person wrote by hand; the page will not change it. */
const MAX_FILE_BYTES = 1024 * 1024;
const SAVED = "Saved. New sessions use it. Sessions already running keep the old settings until they restart.";

const digestOf = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

interface Pending {
    file: string;
    /** Digest of the file as it was, or undefined when there was no file. */
    before: string | undefined;
    text: string;
    after: string;
    draft: string;
    sections: string[];
    action: "add" | "edit" | "remove";
    connection: string;
    expires: number;
}

type Read = { text: string | undefined } | { problem: string };

/** A draft applied to the file as it is, with every problem the whole result has. */
interface Built {
    draft: UiConnectionDraft;
    applied: Applied;
    problems: string[];
    before: string | undefined;
    /** Digest of the draft, which the token is bound to. */
    digest: string;
}

/** The person's own file, looked at the way a save will look at it: a plain file of this user's, or not there. */
function readOwn(file: string): Read {
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: undefined };
        return { problem: "jig.json cannot be looked at, so the page will not change it." };
    }
    if (stat.isSymbolicLink()) {
        return {
            problem:
                "jig.json is a link, and the page does not write through links. Replace it with a plain file first.",
        };
    }
    if (!stat.isFile()) return { problem: "jig.json is not a plain file, so the page will not change it." };
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
        return { problem: "jig.json belongs to another user, so the page will not change it." };
    }
    if (stat.size > MAX_FILE_BYTES)
        return { problem: "jig.json is too large for the page to change. Edit it by hand." };
    try {
        return { text: readFileSync(file, "utf8") };
    } catch {
        return { problem: "jig.json cannot be read, so the page will not change it." };
    }
}

/** A text for the page to read: no credential that is not a reference, and no user or password in an address. */
function shownText(text: string | undefined): string | undefined {
    if (text === undefined) return undefined;
    return hideValues(text, isCredentialPath, isSecretReference).replace(USER_INFO, "$1•••@");
}

export interface ConnectionEditor {
    form(query: UiConnectionFormQuery): UiConnectionForm | undefined;
    preview(raw: unknown): UiConnectionPreview;
    save(token: unknown): UiSaveResult;
    testDraft(raw: unknown, options?: ConnectionTestOptions): Promise<UiConnectionTest>;
}

export function createConnectionEditor(ctx: CliContext): ConnectionEditor {
    const file = ctx.configFile.file;
    const session = `ui-${randomUUID()}`;
    const pending = new Map<string, Pending>();

    const prune = (): void => {
        const now = ctx.now().getTime();
        for (const [token, one] of pending) if (one.expires <= now) pending.delete(token);
        // Oldest first: a new preview makes room by ending the oldest.
        while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
    };

    /** The draft applied to the file as it is now, and the whole result loaded: every problem a save would have. */
    function build(raw: unknown, options: { allowUnchanged?: boolean } = {}): Built | { problems: string[] } {
        const parsed = parseDraft(raw);
        if ("refusal" in parsed) return { problems: [parsed.refusal] };
        const read = readOwn(file);
        if ("problem" in read) return { problems: [read.problem] };
        const jig = loadPolicyConfig({ file, ...(read.text === undefined ? {} : { text: read.text }) });
        const outcome = applyDraft(parsed.draft, { file, text: read.text, jig }, options);
        if (!outcome.ok) return { problems: outcome.problems };
        const checked = loadPolicyConfig({ file, text: outcome.text });
        return {
            draft: parsed.draft,
            applied: outcome,
            problems: checked.problems.map(describeProblem),
            before: read.text,
            digest: digestOf(JSON.stringify(parsed.draft)),
        };
    }

    return {
        form: (query) => connectionForm(loadPolicyConfig({ file }), query),

        preview(raw) {
            const built = build(raw);
            if (!("applied" in built)) return { diff: "", warnings: [], problems: built.problems, file };
            const { applied, problems, before } = built;
            const diff = unifiedDiff(
                shownText(before),
                shownText(applied.text) as string,
                "jig.json (now)",
                "jig.json (after Save)",
            );
            if (problems.length > 0) return { diff, warnings: applied.warnings, problems, file };
            prune();
            const token = randomBytes(24).toString("base64url");
            pending.set(token, {
                file,
                before: before === undefined ? undefined : digestOf(before),
                text: applied.text,
                after: digestOf(applied.text),
                draft: built.digest,
                sections: applied.sections,
                action: built.draft.action,
                connection: applied.connection,
                expires: ctx.now().getTime() + TOKEN_LIFETIME_MS,
            });
            return { diff, warnings: applied.warnings, problems: [], token, file };
        },

        save(token) {
            const refuse = (status: 400 | 403 | 409 | 410 | 500, message: string): UiSaveResult => ({
                ok: false,
                status,
                message,
            });
            // Single use: it is gone whatever comes next, so a refused save asks for a new review.
            const one = typeof token === "string" ? pending.get(token) : undefined;
            if (typeof token === "string") pending.delete(token);
            if (one === undefined || one.expires <= ctx.now().getTime()) {
                return refuse(410, "This review has expired or was already used. Review the change again.");
            }
            if (one.file !== file || digestOf(one.text) !== one.after) {
                return refuse(409, "This review is not for the settings file now in use. Review the change again.");
            }
            const read = readOwn(file);
            if ("problem" in read) return refuse(403, read.problem);
            const now = read.text === undefined ? undefined : digestOf(read.text);
            if (now !== one.before) {
                return refuse(
                    409,
                    "jig.json changed since you reviewed this change. Nothing was saved. Review the change again.",
                );
            }
            const checked = loadPolicyConfig({ file, text: one.text });
            if (checked.problems.length > 0) {
                const said = checked.problems.slice(0, 3).map(describeProblem).join(" ");
                return refuse(409, `The settings would not load cleanly, so nothing was saved. ${said}`);
            }

            let history: string | undefined;
            try {
                if (read.text !== undefined) {
                    const folder = privateDirIn(ctx.stateDir, "settings-history");
                    history = copyOld(folder, read.text, ctx.now());
                    replacePrivateFile(file, one.text);
                } else {
                    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
                    createPrivateFile(file, one.text);
                }
            } catch {
                return refuse(500, "jig.json could not be written. Nothing was changed.");
            }

            let message = SAVED;
            try {
                const at = ctx.now();
                writeRecord(
                    settingsRecord(
                        {
                            session,
                            file,
                            sections: one.sections,
                            action: one.action,
                            connection: one.connection,
                            proof: "session",
                            ...(one.before === undefined ? {} : { before: one.before }),
                            after: one.after,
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
            return { ok: true, message, file, ...(history === undefined ? {} : { history }) };
        },

        async testDraft(raw, options = {}) {
            const fail = (summary: string): UiConnectionTest => ({ ok: false, summary, at: ctx.now().toISOString() });
            const built = build(raw, { allowUnchanged: true });
            if (!("applied" in built)) return fail(built.problems[0] as string);
            const { draft } = built;
            if (draft.action === "remove") return fail("A connection that is being removed cannot be tested.");
            if (draft.connector === "git")
                return fail(
                    "The git rules are read, not connected to, so there is nothing to test. Review the change to see what it does.",
                );
            if (built.problems.length > 0) return fail(`These settings would not load: ${built.problems[0]}`);
            // A draft that leaves everything to the company's file has no section of the person's: the connection is
            // tested as it stands.
            const section = built.applied.section;
            return probeWith(
                ctx,
                {
                    connector: draft.connector,
                    ...(draft.environment === undefined ? {} : { environment: draft.environment }),
                    ...(section === undefined ? {} : { section: { name: draft.connector, value: section } }),
                },
                options,
            );
        },
    };
}

/** Copies the file as it was into the history folder, named by its time (UTC), mode 0600; never over another copy. */
function copyOld(folder: string, text: string, now: Date): string {
    const stamp = now
        .toISOString()
        .replace(/\.\d+Z$/, "Z")
        .replaceAll(":", "-");
    for (let n = 0; n < 50; n++) {
        const target = path.join(folder, `${stamp}${n === 0 ? "" : `-${n + 1}`}-jig.json`);
        if (existsSync(target)) continue;
        createPrivateFile(target, text);
        return target;
    }
    throw new Error("too many copies in one second");
}
