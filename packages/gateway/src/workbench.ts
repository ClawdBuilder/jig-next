// The gateway's side of the workbench channel (`WORKBENCH_APPROVALS` in the protocol): a question that needs the person's
// yes goes to the open workbench (`jig ui`) instead of the MCP form, and the call is held until the answer comes back.
//
//   questions/<id>.json   written here, one per waiting question, with a fresh passkey challenge for each yes
//   answers/<id>.json     written by the workbench, read here once and deleted
//
// The workbench is a relay and is not trusted. A yes runs a call only after `verifyYes` checked the passkey assertion in
// it here (workbench-answer.ts); an answer that is malformed or does not verify is refused, a short problem is written
// into the question file for the page to show, and the question keeps waiting. Files are private (0600, in folders of
// 0700), written under a temporary name and renamed into place, and read only when they are plain files of this user's.
import { privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { WORKBENCH_APPROVALS } from "@clawdbuilder/jig-protocol";
import type { WorkbenchChoice, WorkbenchPresence, WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { isObject, oneLine, PasskeyStore, passkeysFile, RP_ID, toBase64Url } from "@clawdbuilder/jig-runtime";
import type { ApprovalRequest } from "@clawdbuilder/jig-runtime";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, rmSync, watch } from "node:fs";
import path from "node:path";
import { parseAnswer, refusal, verifyYes } from "./workbench-answer.ts";
import { isAlive, isPrivateFolder, readPlainFile, UUID } from "./workbench-files.ts";

const { dir, presenceFile, questionsDir, answersDir, questionMaxBytes, answerMaxBytes } = WORKBENCH_APPROVALS;

/** `jig ui` listens on localhost with a port of its own. */
const ORIGIN = /^http:\/\/localhost:[1-9]\d{0,4}$/;
const PRESENCE_MAX_BYTES = 4 * 1024;
/** How often a waiting call looks for an answer the folder watcher did not report. */
const ANSWER_POLL_MS = 1000;
/** How soon a call looks again at an answer file that was not yet in place. */
const RETRY_MS = 50;
/** How often a waiting call checks that the workbench is still there. */
const PRESENCE_POLL_MS = 2000;
/** Questions this gateway has in the workbench at once. A call that finds the room full asks the usual way. */
const MAX_WAITING = 20;
/** Room left in a question file for the problem line the gateway may add later. */
const HEADROOM_BYTES = 16 * 1024;
/** Question files looked at in one sweep for those of a gateway that is gone. */
const SWEEP_LIMIT = 200;
/** An answer with no question is left this long before it is removed. */
const ORPHAN_ANSWER_MS = 10 * 60 * 1000;
const CUT = "\n\n(The rest of this preview was too long to show here, and was cut.)";

export interface WorkbenchOptions {
    stateDir: string;
    /** How long a question waits for its answer. */
    ttlMs: number;
    /** Milliseconds. Default: the clock. */
    now?: () => number;
    /** Removes what the person must not see from a name or a path. */
    redact(text: string): string;
}

/** What is asked: the question as the form shows it, already cleaned for the person. */
export interface Asked {
    request: ApprovalRequest;
    cwd: string;
    agent?: string;
}

export interface Published {
    id: string;
    askedAt: number;
    expiresAt: number;
}

/** How a wait ended. */
export type Waited =
    | { kind: "answer"; choice: WorkbenchChoice }
    /** Nobody answered in time. */
    | { kind: "expired" }
    /** The workbench closed, moved to another address, or has no trusted passkey left. */
    | { kind: "gone" }
    | { kind: "aborted" };

export interface Workbench {
    /** The open workbench, when a question can go there: its file parses, its process runs, and a passkey is trusted. Cheap. */
    available(): WorkbenchPresence | undefined;
    /** Writes the question. Undefined when it cannot be put there; the caller asks the usual way. */
    publish(asked: Asked): Published | undefined;
    /** Waits for a verified answer, until the question's time is up, the workbench goes, or `signal` aborts. */
    wait(id: string, signal: AbortSignal): Promise<Waited>;
    /** Removes the question and any answer. */
    settle(id: string): void;
    /** Settles every question this gateway has out. */
    settleAll(): void;
}

interface Held {
    question: WorkbenchQuestion;
    /** The file as written, to see that nothing changed it. */
    text: string;
    file: string;
    answerFile: string;
    expiresAt: number;
    /** Ends the wait, if there is one. */
    end?: (outcome: Waited) => void;
}

function parsePresence(text: string): WorkbenchPresence | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return undefined;
    }
    if (!isObject(value) || value.version !== 1) return undefined;
    const { pid, origin, startedAt } = value;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
    if (typeof origin !== "string" || !ORIGIN.test(origin) || Number(origin.split(":")[2]) > 65535) return undefined;
    if (typeof startedAt !== "string" || startedAt.length > 64) return undefined;
    return { version: 1, pid, origin, startedAt };
}

const bytes = (text: string): number => Buffer.byteLength(text);
const serialize = (question: WorkbenchQuestion): string => `${JSON.stringify(question)}\n`;

/** The question as file text no bigger than `max`: a long body is cut, with a line that says so. Undefined when it does
 *  not fit even without a body. */
function fitted(question: WorkbenchQuestion, max: number): string | undefined {
    const whole = serialize(question);
    if (bytes(whole) <= max) return whole;
    const { body } = question;
    if (body === undefined) return undefined;
    const attempt = (keep: number): string => {
        // Not half of a surrogate pair.
        const end = keep > 0 && /[\ud800-\udbff]/.test(body[keep - 1] ?? "") ? keep - 1 : keep;
        return serialize({ ...question, body: `${body.slice(0, end)}${CUT}` });
    };
    if (bytes(attempt(0)) > max) return undefined;
    let low = 0;
    let high = body.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (bytes(attempt(middle)) <= max) low = middle;
        else high = middle - 1;
    }
    return attempt(low);
}

function discard(file: string): void {
    try {
        rmSync(file, { force: true });
    } catch {
        // Not ours to remove, or a folder: the workbench and the next sweep deal with what is left.
    }
}

export function createWorkbench(options: WorkbenchOptions): Workbench {
    const { stateDir, ttlMs } = options;
    const now = options.now ?? Date.now;
    const root = path.join(stateDir, dir);
    const places = {
        presence: path.join(root, presenceFile),
        questions: path.join(root, questionsDir),
        answers: path.join(root, answersDir),
    };
    const waiting = new Map<string, Held>();

    const trusted = () => new PasskeyStore(passkeysFile(stateDir)).read().passkeys;
    /** A name or a path for the page: redacted, on one line, and not long. */
    const shown = (text: string): string => oneLine(options.redact(text).replace(/[\u0000-\u001f\u007f]/g, " "), 200);

    function available(): WorkbenchPresence | undefined {
        try {
            const read = readPlainFile(places.presence, PRESENCE_MAX_BYTES);
            if (!("text" in read) || !isPrivateFolder(root)) return undefined;
            const presence = parsePresence(read.text);
            if (presence === undefined || !isAlive(presence.pid)) return undefined;
            return trusted().length > 0 ? presence : undefined;
        } catch {
            return undefined;
        }
    }

    /** Best effort: the question files of gateways that are gone, and answers that belong to no question. */
    function sweep(): void {
        let names: string[];
        try {
            names = readdirSync(places.questions).slice(0, SWEEP_LIMIT);
        } catch {
            return;
        }
        for (const name of names) {
            const id = name.endsWith(".json") ? name.slice(0, -5) : "";
            if (!UUID.test(id) || waiting.has(id)) continue;
            const read = readPlainFile(path.join(places.questions, name), questionMaxBytes);
            if (!("text" in read)) continue;
            try {
                const { gatewayPid } = JSON.parse(read.text) as { gatewayPid?: unknown };
                if (typeof gatewayPid !== "number" || !Number.isSafeInteger(gatewayPid) || gatewayPid <= 0) continue;
                if (isAlive(gatewayPid)) continue;
            } catch {
                continue;
            }
            discard(path.join(places.questions, name));
            discard(path.join(places.answers, name));
        }
        try {
            for (const name of readdirSync(places.answers).slice(0, SWEEP_LIMIT)) {
                const id = name.endsWith(".json") ? name.slice(0, -5) : "";
                if (!UUID.test(id) || waiting.has(id) || existsSync(path.join(places.questions, name))) continue;
                const file = path.join(places.answers, name);
                if (Date.now() - lstatSync(file).mtimeMs > ORPHAN_ANSWER_MS) discard(file);
            }
        } catch {
            // No folder, or a file gone meanwhile.
        }
    }

    function publish({ request, cwd, agent }: Asked): Published | undefined {
        try {
            if (waiting.size >= MAX_WAITING) return undefined;
            const presence = available();
            if (presence === undefined) return undefined;
            const credentialIds = trusted().map((key) => key.credentialId);
            // A folder that was made some other way is not written into.
            for (const folder of [places.questions, places.answers]) {
                if (existsSync(folder) && !isPrivateFolder(folder)) return undefined;
            }
            privateDirIn(stateDir, dir, questionsDir);
            privateDirIn(stateDir, dir, answersDir);
            if (!isPrivateFolder(places.questions) || !isPrivateFolder(places.answers)) return undefined;
            sweep();

            const id = randomUUID();
            const askedAt = now();
            const expiresAt = askedAt + ttlMs;
            const { preview, classification } = request;
            const choices: WorkbenchChoice[] = [
                "allow",
                ...(request.allowSession ? (["allow-session"] as const) : []),
                "decline",
            ];
            const challenge = (): string => toBase64Url(randomBytes(32));
            const question: WorkbenchQuestion = {
                version: 1,
                id,
                gatewayPid: process.pid,
                ...(agent === undefined ? {} : { agent: shown(agent) }),
                cwd: shown(cwd),
                tool: shown(request.tool),
                ...(classification.action === undefined ? {} : { action: shown(classification.action) }),
                environment: shown(classification.environment),
                header: request.header,
                summary: preview.summary,
                ...(preview.body === undefined ? {} : { body: preview.body }),
                ...(preview.body === undefined || preview.format === undefined ? {} : { format: preview.format }),
                askedAt: new Date(askedAt).toISOString(),
                expiresAt: new Date(expiresAt).toISOString(),
                choices,
                passkey: {
                    rpId: RP_ID,
                    origin: presence.origin,
                    credentialIds,
                    challenges: {
                        allow: challenge(),
                        ...(request.allowSession ? { "allow-session": challenge() } : {}),
                    },
                },
            };
            const text = fitted(question, questionMaxBytes - HEADROOM_BYTES);
            if (text === undefined) return undefined;
            const file = path.join(places.questions, `${id}.json`);
            replacePrivateFile(file, text);
            waiting.set(id, {
                question: JSON.parse(text) as WorkbenchQuestion,
                text,
                file,
                answerFile: path.join(places.answers, `${id}.json`),
                expiresAt,
            });
            return { id, askedAt, expiresAt };
        } catch {
            return undefined;
        }
    }

    /** Says in the question file why an answer was not used, for the page to show. The question keeps waiting. */
    function refuse(held: Held, problem: string, rewrite = false): undefined {
        if (held.question.problem === problem && !rewrite) return undefined;
        held.question = { ...held.question, problem };
        held.text = serialize(held.question);
        try {
            replacePrivateFile(held.file, held.text);
        } catch {
            // The page shows no reason; the question still waits.
        }
        return undefined;
    }

    /** What the workbench answered, once it is verified. Anything else is refused and nothing runs. */
    function take(held: Held): WorkbenchChoice | "retry" | undefined {
        try {
            if (!isPrivateFolder(places.answers)) {
                return refuse(held, refusal("The folder for answers is not private to this user."));
            }
            const read = readPlainFile(held.answerFile, answerMaxBytes);
            if ("missing" in read) return undefined;
            // The workbench has not finished putting the file in place: look again soon, and do not use it up.
            if ("notReady" in read) return "retry";
            // An answer is used up whatever it says: a copy written again finds nothing, and one that is refused is not
            // read again.
            discard(held.answerFile);
            if ("refused" in read) return refuse(held, refusal(`The answer file ${read.refused}.`));
            const parsed = parseAnswer(read.text, held.question);
            if ("problem" in parsed) return refuse(held, parsed.problem);
            if (parsed.choice === "decline") return "decline";
            // The person decided from what the file said, so it must still say what was written.
            const current = readPlainFile(held.file, questionMaxBytes);
            if (!("text" in current) || current.text !== held.text) {
                return refuse(
                    held,
                    refusal("The question was changed by something else, so that answer was not used."),
                    true,
                );
            }
            if (parsed.assertion === undefined) return refuse(held, refusal("A yes came without a passkey answer."));
            const problem = verifyYes({
                stateDir,
                question: held.question,
                choice: parsed.choice,
                assertion: parsed.assertion,
                now: () => new Date(now()),
            });
            return problem === undefined ? parsed.choice : refuse(held, problem.problem);
        } catch {
            return refuse(held, refusal("The answer could not be checked."));
        }
    }

    function wait(id: string, signal: AbortSignal): Promise<Waited> {
        const held = waiting.get(id);
        if (held === undefined || signal.aborted) return Promise.resolve({ kind: "aborted" });
        return new Promise<Waited>((resolve) => {
            const stops: Array<() => void> = [];
            let ended = false;
            const end = (outcome: Waited): void => {
                if (ended) return;
                ended = true;
                for (const stop of stops) stop();
                resolve(outcome);
            };
            held.end = end;
            let retry: NodeJS.Timeout | undefined;
            stops.push(() => clearTimeout(retry));
            const look = (): void => {
                if (ended) return;
                const choice = take(held);
                if (choice === "retry") {
                    clearTimeout(retry);
                    retry = setTimeout(look, RETRY_MS);
                    retry.unref();
                } else if (choice !== undefined) end({ kind: "answer", choice });
            };
            const onAbort = (): void => end({ kind: "aborted" });
            signal.addEventListener("abort", onAbort, { once: true });
            stops.push(() => signal.removeEventListener("abort", onAbort));

            const answers = setInterval(look, ANSWER_POLL_MS);
            const presence = setInterval(() => {
                if (available()?.origin !== held.question.passkey.origin) end({ kind: "gone" });
            }, PRESENCE_POLL_MS);
            const expiry = setTimeout(() => end({ kind: "expired" }), Math.max(0, held.expiresAt - now()));
            for (const timer of [answers, presence, expiry]) timer.unref();
            stops.push(() => {
                clearInterval(answers);
                clearInterval(presence);
                clearTimeout(expiry);
            });
            try {
                // The poll covers a platform where the folder cannot be watched.
                const watcher = watch(places.answers, { persistent: false }, (_, name) => {
                    if (name === null || name.startsWith(id)) look();
                });
                watcher.on("error", () => undefined);
                stops.push(() => watcher.close());
            } catch {
                // Polling only.
            }
            look();
        });
    }

    function settle(id: string): void {
        const held = waiting.get(id);
        if (held === undefined) return;
        waiting.delete(id);
        held.end?.({ kind: "aborted" });
        discard(held.file);
        discard(held.answerFile);
    }

    return {
        available,
        publish,
        wait,
        settle,
        settleAll() {
            for (const id of [...waiting.keys()]) settle(id);
        },
    };
}
