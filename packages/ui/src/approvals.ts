// The workbench's side of the approval channel: files in `<stateDir>/approvals/` (see WORKBENCH_APPROVALS in the protocol
// package). A gateway that needs the person's yes writes a question there; this file lists the questions for the page,
// takes the page's answer and writes it back for the gateway. It decides nothing:
//   - a yes carries a passkey assertion that the gateway verifies itself, over a challenge it made, so nothing written
//     here approves a call by itself;
//   - the files are written by programs the agent may run, so every one is hostile input: it is read only when it is a
//     plain file of this user's that no one else can write and that is not too big, and it is parsed field by field.
// Every file written here is private (0600, in folders of 0700) and appears under its name complete.
import { createHash, randomBytes } from "node:crypto";
import {
    chmodSync,
    closeSync,
    constants,
    fstatSync,
    linkSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readSync,
    renameSync,
    unlinkSync,
} from "node:fs";
import type { Stats } from "node:fs";
import path from "node:path";
import { createPrivateFile, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { WORKBENCH_APPROVALS } from "@clawdbuilder/jig-protocol";
import type {
    WorkbenchAnswer,
    WorkbenchAssertion,
    WorkbenchChoice,
    WorkbenchPresence,
    WorkbenchQuestion,
} from "@clawdbuilder/jig-protocol";
import { HttpError } from "./http.ts";
import type { UiApprovals } from "./types.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QUESTION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
const ORIGIN = /^http:\/\/localhost:\d{1,5}$/;
/** A challenge is 32 random bytes in base64url. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const CHOICES: readonly WorkbenchChoice[] = ["allow", "allow-session", "decline"];
const FORMATS: readonly string[] = ["markdown", "diff", "text"];

/** How many question files are looked at, and how many questions are shown, so a flooded folder cannot slow the page. */
const MAX_FILES = 200;
const MAX_QUESTIONS = 50;
const MAX_PASSKEYS_BYTES = 1024 * 1024;
const MAX_PRESENCE_BYTES = 4096;
/** The registry holds at most 10 keys; a question may name a few more than that without being refused. */
const MAX_CREDENTIAL_IDS = 32;
const MAX_CREDENTIAL_ID_CHARS = 1400;
/** Most fields of a question are a line or two; the body is the one that is large. */
const MAX_LINE = 256;
const MAX_HEADER = 2000;
const MAX_SUMMARY = 20_000;
const MAX_PROBLEM = 2000;

/** The largest each field of a passkey assertion may be, in bytes once decoded. */
const ASSERTION_CAPS: Readonly<Record<keyof WorkbenchAssertion, number>> = {
    clientDataJSON: 8 * 1024,
    authenticatorData: 4 * 1024,
    signature: 2 * 1024,
    credentialId: 2 * 1024,
    userHandle: 512,
};
const REQUIRED_FIELDS = ["credentialId", "clientDataJSON", "authenticatorData", "signature"] as const;

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a file or folder is this user's and cannot be written by anyone else. (On a system with no user ids: always.) */
function isPrivate(stat: Stats): boolean {
    if (typeof process.getuid !== "function") return true;
    return stat.uid === process.getuid() && (stat.mode & 0o022) === 0;
}

function plainFolder(dir: string): boolean {
    try {
        const stat = lstatSync(dir);
        return stat.isDirectory() && isPrivate(stat);
    } catch {
        return false;
    }
}

/** What identifies a file's state: a change of content, of owner or of permissions (ctime) gives another stamp. */
const stampOf = (stat: Stats): string => `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}:${stat.mode}`;

/** The text of a plain file of this user's with at most `max` bytes, or undefined. A link, a FIFO, a file with two links,
 *  one that others can write, one that is too big or that is not UTF-8 is refused. */
function readPlainText(file: string, max: number): string | undefined {
    let fd: number;
    try {
        fd = openSync(file, READ_FLAGS);
    } catch {
        return undefined;
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || !isPrivate(stat) || stat.size > max) return undefined;
        // One byte more than the file had, so a file that grew after the check is refused.
        const buffer = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < buffer.length) {
            const read = readSync(fd, buffer, length, buffer.length - length, null);
            if (read === 0) break;
            length += read;
        }
        if (length > stat.size) return undefined;
        return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
    } catch {
        return undefined;
    } finally {
        closeSync(fd);
    }
}

function readPlainJson(file: string, max: number): unknown {
    const text = readPlainText(file, max);
    if (text === undefined) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM: the process is there and is another user's.
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}

/** A string of one to `max` characters, or undefined. */
function line(value: unknown, max: number): string | undefined {
    return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

/** A string that is optional: absent is fine and gives undefined; present and wrong is `false`. */
function optional(value: unknown, max: number): string | undefined | false {
    if (value === undefined) return undefined;
    return typeof value === "string" && value.length > 0 && value.length <= max ? value : false;
}

const isTime = (value: unknown): value is string =>
    typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));

/** A question from a file, as the page may have it, or undefined when it is not one. Unknown keys are not copied. */
function parseQuestion(value: unknown, id: string): WorkbenchQuestion | undefined {
    if (!isRecord(value) || value.version !== 1 || value.id !== id) return undefined;
    const pid = value.gatewayPid;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
    const cwd = line(value.cwd, 4096);
    const tool = line(value.tool, MAX_LINE);
    const header = line(value.header, MAX_HEADER);
    const summary =
        typeof value.summary === "string" && value.summary.length <= MAX_SUMMARY ? value.summary : undefined;
    const agent = optional(value.agent, MAX_LINE);
    const action = optional(value.action, MAX_LINE);
    const environment = optional(value.environment, MAX_LINE);
    const problem = optional(value.problem, MAX_PROBLEM);
    const body = value.body === undefined ? undefined : typeof value.body === "string" ? value.body : false;
    const format =
        value.format === undefined ? undefined : FORMATS.includes(value.format as string) ? value.format : false;
    if (cwd === undefined || tool === undefined || header === undefined || summary === undefined) return undefined;
    if (agent === false || action === false || environment === false || problem === false) return undefined;
    if (body === false || format === false) return undefined;
    if (!isTime(value.askedAt) || !isTime(value.expiresAt)) return undefined;
    const choices = parseChoices(value.choices);
    const passkey = choices === undefined ? undefined : parsePasskey(value.passkey, choices);
    if (choices === undefined || passkey === undefined) return undefined;
    return {
        version: 1,
        id,
        gatewayPid: pid,
        ...(agent === undefined ? {} : { agent }),
        cwd,
        tool,
        ...(action === undefined ? {} : { action }),
        ...(environment === undefined ? {} : { environment }),
        header,
        summary,
        ...(body === undefined ? {} : { body }),
        ...(format === undefined ? {} : { format: format as "markdown" | "diff" | "text" }),
        askedAt: value.askedAt,
        expiresAt: value.expiresAt,
        choices,
        passkey,
        ...(problem === undefined ? {} : { problem }),
    };
}

/** The choices of a question: each one known and listed once, and always a yes (`allow`) and a no (`decline`). */
function parseChoices(value: unknown): WorkbenchChoice[] | undefined {
    if (!Array.isArray(value) || value.length > CHOICES.length) return undefined;
    const choices: WorkbenchChoice[] = [];
    for (const choice of value) {
        if (!CHOICES.includes(choice) || choices.includes(choice)) return undefined;
        choices.push(choice);
    }
    return choices.includes("allow") && choices.includes("decline") ? choices : undefined;
}

function parsePasskey(value: unknown, choices: readonly WorkbenchChoice[]): WorkbenchQuestion["passkey"] | undefined {
    if (!isRecord(value) || value.rpId !== "localhost") return undefined;
    if (typeof value.origin !== "string" || !ORIGIN.test(value.origin)) return undefined;
    const ids = value.credentialIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_CREDENTIAL_IDS) return undefined;
    for (const id of ids) {
        if (typeof id !== "string" || id.length > MAX_CREDENTIAL_ID_CHARS || !BASE64URL.test(id)) return undefined;
    }
    const given = value.challenges;
    if (!isRecord(given) || typeof given.allow !== "string" || !CHALLENGE.test(given.allow)) return undefined;
    // A challenge is needed for each yes the question offers; one for a yes it does not offer is left out.
    const challenges: WorkbenchQuestion["passkey"]["challenges"] = { allow: given.allow };
    if (choices.includes("allow-session")) {
        const session = given["allow-session"];
        if (typeof session !== "string" || !CHALLENGE.test(session)) return undefined;
        challenges["allow-session"] = session;
    }
    return { rpId: "localhost", origin: value.origin, credentialIds: ids as string[], challenges };
}

/** A base64url field of an assertion, canonical and within its cap once decoded. */
function checkField(name: keyof WorkbenchAssertion, value: unknown): string {
    const cap = ASSERTION_CAPS[name];
    const fail = (): never => {
        throw new HttpError(400, `The passkey answer has a bad ${name}.`);
    };
    // Four characters hold three bytes: anything longer than the cap allows is refused before it is decoded.
    if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil((cap * 4) / 3)) return fail();
    if (!BASE64URL.test(value)) return fail();
    const bytes = Buffer.from(value, "base64url");
    if (bytes.length === 0 || bytes.length > cap || bytes.toString("base64url") !== value) return fail();
    return value;
}

function checkAssertion(value: unknown): WorkbenchAssertion {
    if (!isRecord(value)) throw new HttpError(400, "The passkey answer is not an object.");
    const known: ReadonlySet<string> = new Set(Object.keys(ASSERTION_CAPS));
    for (const key of Object.keys(value)) {
        if (!known.has(key)) throw new HttpError(400, "The passkey answer has a field the workbench does not know.");
    }
    const assertion = {
        credentialId: checkField("credentialId", value.credentialId),
        clientDataJSON: checkField("clientDataJSON", value.clientDataJSON),
        authenticatorData: checkField("authenticatorData", value.authenticatorData),
        signature: checkField("signature", value.signature),
    } satisfies Record<(typeof REQUIRED_FIELDS)[number], string>;
    return value.userHandle === undefined
        ? assertion
        : { ...assertion, userHandle: checkField("userHandle", value.userHandle) };
}

/** What the page asked to answer, checked for form only: the question it names is looked up afterwards. */
export interface AnswerRequest {
    id: string;
    choice: WorkbenchChoice;
    assertion?: WorkbenchAssertion;
}

/** Throws a 400 (an `HttpError`) unless the body is `{ id, choice, assertion? }` and nothing else. */
export function checkAnswer(body: unknown): AnswerRequest {
    if (!isRecord(body)) throw new HttpError(400, "The answer must be a JSON object.");
    for (const key of Object.keys(body)) {
        if (key !== "id" && key !== "choice" && key !== "assertion") {
            throw new HttpError(400, "The answer has a field the workbench does not know.");
        }
    }
    const { id, choice } = body;
    if (typeof id !== "string" || !UUID.test(id)) throw new HttpError(400, "That is not a question id.");
    if (typeof choice !== "string" || !CHOICES.includes(choice as WorkbenchChoice)) {
        throw new HttpError(400, "That is not an answer the workbench knows.");
    }
    if (choice === "decline") {
        if (body.assertion !== undefined) throw new HttpError(400, "A no takes no passkey.");
        return { id, choice };
    }
    if (body.assertion === undefined) throw new HttpError(400, "A yes needs a passkey.");
    return { id, choice: choice as WorkbenchChoice, assertion: checkAssertion(body.assertion) };
}

/** Whether anything is at a path, a link included. What cannot be looked at counts as there. */
function present(file: string): boolean {
    try {
        lstatSync(file);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
}

/** A folder made private (0700), or tightened to it. It must be a plain folder of this user's, not a link. */
function ensurePrivateFolder(dir: string): void {
    let stat: Stats | undefined;
    try {
        stat = lstatSync(dir);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (stat === undefined) mkdirSync(dir, { recursive: true, mode: 0o700 });
    else if (!stat.isDirectory() || (typeof process.getuid === "function" && stat.uid !== process.getuid())) {
        throw new Error(`${dir} is not a plain folder of this user's`);
    }
    chmodSync(dir, 0o700);
}

/** Errors of a file system that cannot make a hard link. */
const NO_LINKS: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EMLINK", "ENOSYS"]);

export interface ApprovalsOptions {
    stateDir: string;
    /** Milliseconds since the epoch. Default: `Date.now`. */
    now?: () => number;
    /** The process id `claim` writes. Default: this process's. */
    pid?: number;
    /** Whether a process is running. Default: `process.kill(pid, 0)`. */
    alive?: (pid: number) => boolean;
}

export class Approvals {
    private readonly stateDir: string;
    private readonly now: () => number;
    private readonly pid: number;
    private readonly alive: (pid: number) => boolean;
    private origin: string | undefined;
    /** Parsed question files by name and stamp (null: not a question), so a poll reads a file once, not every second. */
    private readonly parsed = new Map<string, WorkbenchQuestion | null>();
    private passkeysSeen: { stamp: string; count: number } | undefined;

    public constructor(options: ApprovalsOptions) {
        this.stateDir = options.stateDir;
        this.now = options.now ?? Date.now;
        this.pid = options.pid ?? process.pid;
        this.alive = options.alive ?? pidAlive;
    }

    private get dir(): string {
        return path.join(this.stateDir, WORKBENCH_APPROVALS.dir);
    }

    private get presenceFile(): string {
        return path.join(this.dir, WORKBENCH_APPROVALS.presenceFile);
    }

    /** Tells the gateways that this workbench is open, at `origin` (`http://localhost:<port>`). Throws when it cannot. */
    public claim(origin: string): void {
        if (!ORIGIN.test(origin)) throw new Error(`${origin} is not a workbench origin`);
        this.origin = origin;
        ensurePrivateFolder(this.dir);
        ensurePrivateFolder(path.join(this.dir, WORKBENCH_APPROVALS.questionsDir));
        ensurePrivateFolder(path.join(this.dir, WORKBENCH_APPROVALS.answersDir));
        const presence: WorkbenchPresence = {
            version: 1,
            pid: this.pid,
            origin,
            startedAt: new Date(this.now()).toISOString(),
        };
        replacePrivateFile(this.presenceFile, `${JSON.stringify(presence)}\n`);
    }

    /** Takes the presence file away, but only when it still names this process: another workbench may have taken over. */
    public release(): void {
        const presence = readPlainJson(this.presenceFile, MAX_PRESENCE_BYTES);
        if (!isRecord(presence) || presence.pid !== this.pid) return;
        try {
            unlinkSync(this.presenceFile);
        } catch {
            // Already gone.
        }
    }

    /** The questions that wait here, oldest first, and how many passkeys are registered. */
    public list(): UiApprovals {
        return { questions: this.scan().questions, passkeys: this.passkeyCount() };
    }

    /** A cheap fingerprint of the questions and the registry: it changes when either does. */
    public revision(): string {
        const { stamps, questions } = this.scan();
        const parts = [stamps, questions.map((question) => question.id), this.passkeyStamp()];
        return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
    }

    /**
     * Writes the person's answer for the gateway. The body is checked for form (400), the question must be one `list`
     * shows (404) and offer that choice (400), and a question takes one answer (409). The signature is not looked at: the
     * gateway verifies it.
     */
    public answer(body: unknown): void {
        const request = checkAnswer(body);
        const question = this.scan().questions.find((one) => one.id === request.id);
        if (question === undefined) throw new HttpError(404, "That question is not waiting any more.");
        if (!question.choices.includes(request.choice)) {
            throw new HttpError(400, "This question does not offer that answer.");
        }
        const answer: WorkbenchAnswer = {
            version: 1,
            id: request.id,
            choice: request.choice,
            ...(request.assertion === undefined ? {} : { assertion: request.assertion }),
            answeredAt: new Date(this.now()).toISOString(),
        };
        const text = `${JSON.stringify(answer)}\n`;
        if (text.length > WORKBENCH_APPROVALS.answerMaxBytes) throw new HttpError(400, "The answer is too big.");
        this.writeAnswer(request.id, text);
    }

    /** The answer file appears under its name complete and only if there was none: a temporary file is linked into place. */
    private writeAnswer(id: string, text: string): void {
        const dir = path.join(this.dir, WORKBENCH_APPROVALS.answersDir);
        ensurePrivateFolder(this.dir);
        ensurePrivateFolder(dir);
        const file = path.join(dir, `${id}.json`);
        const taken = new HttpError(409, "That question already has an answer.");
        if (present(file)) throw taken;
        const temp = path.join(dir, `.${id}.${randomBytes(6).toString("hex")}.tmp`);
        createPrivateFile(temp, text);
        try {
            linkSync(temp, file);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? "";
            if (code === "EEXIST") throw taken;
            // A file system with no hard links gets the rename, which is whole but not exclusive.
            if (!NO_LINKS.has(code)) throw error;
            renameSync(temp, file);
        } finally {
            try {
                unlinkSync(temp);
            } catch {
                // Renamed into place, or never made.
            }
        }
    }

    /** Every question file's stamp, and the questions among them that this workbench shows. */
    private scan(): { stamps: string[]; questions: WorkbenchQuestion[] } {
        const folder = path.join(this.dir, WORKBENCH_APPROVALS.questionsDir);
        const none = { stamps: [], questions: [] };
        if (this.origin === undefined || !plainFolder(this.dir) || !plainFolder(folder)) return none;
        let names: string[];
        try {
            names = readdirSync(folder);
        } catch {
            return none;
        }
        const stamps: string[] = [];
        const questions: WorkbenchQuestion[] = [];
        const keep = new Set<string>();
        const now = this.now();
        for (const name of names
            .filter((one) => QUESTION_FILE.test(one))
            .sort()
            .slice(0, MAX_FILES)) {
            const match = QUESTION_FILE.exec(name) as RegExpExecArray;
            const file = path.join(folder, name);
            let stat: Stats;
            try {
                stat = lstatSync(file);
            } catch {
                continue;
            }
            if (!stat.isFile()) continue;
            const key = `${name}:${stampOf(stat)}`;
            keep.add(key);
            stamps.push(key);
            let question = this.parsed.get(key);
            if (question === undefined) {
                const json =
                    stat.size > WORKBENCH_APPROVALS.questionMaxBytes
                        ? undefined
                        : readPlainJson(file, WORKBENCH_APPROVALS.questionMaxBytes);
                question = parseQuestion(json, match[1] as string) ?? null;
                this.parsed.set(key, question);
            }
            if (question === null) continue;
            // What changes with time, or with another process, is checked on every look, not kept.
            if (Date.parse(question.expiresAt) <= now) continue;
            if (question.passkey.origin !== this.origin) continue;
            if (!this.alive(question.gatewayPid)) continue;
            questions.push(question);
        }
        for (const key of this.parsed.keys()) if (!keep.has(key)) this.parsed.delete(key);
        questions.sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt) || a.id.localeCompare(b.id));
        return { stamps, questions: questions.slice(0, MAX_QUESTIONS) };
    }

    private get passkeysPath(): string {
        return path.join(this.stateDir, "review", "passkeys.json");
    }

    private passkeyStamp(): string {
        try {
            return stampOf(lstatSync(this.passkeysPath));
        } catch {
            return "-";
        }
    }

    /**
     * How many registry entries say the person confirmed them. A light read for the page, which only needs to know whether
     * questions can come here: it checks no key. The gateway makes the real check, key by key, when it answers.
     */
    private passkeyCount(): number {
        const stamp = this.passkeyStamp();
        if (stamp === "-") return 0;
        if (this.passkeysSeen?.stamp === stamp) return this.passkeysSeen.count;
        const file = readPlainJson(this.passkeysPath, MAX_PASSKEYS_BYTES);
        const list = isRecord(file) && file.version === 1 && Array.isArray(file.passkeys) ? file.passkeys : [];
        const count = list.filter(
            (entry) => isRecord(entry) && typeof entry.confirmedAt === "string" && entry.confirmedAt !== "",
        ).length;
        this.passkeysSeen = { stamp, count };
        return count;
    }
}
