// Reading what each model message used from a Claude Code transcript: one JSON object per line, appended as the session
// goes. Claude Code writes a message in several lines (one for each block of its content), all with the same message id
// and the same usage, so a message is the last line of its id. It runs inside the hook, so it reads only what was added
// since the last read, and it reaches neither the network nor a child process.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** One model message's tokens, as the transcript counts them. */
export interface TranscriptMessage {
    /** The provider's id of the message (else the request's, else the line's). */
    id: string;
    model: string;
    time: Date | undefined;
    session: string | undefined;
    /** Input tokens that were neither read from the cache nor written to it. */
    input: number;
    /** Output tokens, thinking included. */
    output: number;
    cacheRead: number;
    cacheWrite: number;
    /** The part of `cacheWrite` with the 1-hour lifetime. */
    cacheWrite1h: number;
    /** The message was a subagent's, as the line says. */
    sidechain: boolean;
    agentId: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** A token count: a whole number of 0 or more. Anything else is 0. */
const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** The message a transcript line holds, or undefined for a line that is not one that cost anything. */
function messageOf(line: unknown): TranscriptMessage | undefined {
    if (!isRecord(line) || line.type !== "assistant" || !isRecord(line.message)) return undefined;
    const { message } = line;
    const model = text(message.model);
    // Claude Code's own notes to the person (an interrupted request, an error) are written as assistant lines of this model.
    if (model === undefined || model === "<synthetic>" || !isRecord(message.usage)) return undefined;
    const id = text(message.id) ?? text(line.requestId) ?? text(line.uuid);
    if (id === undefined) return undefined;
    const { usage } = message;
    const created = isRecord(usage.cache_creation) ? usage.cache_creation : {};
    const hour = count(created.ephemeral_1h_input_tokens);
    const written =
        usage.cache_creation_input_tokens === undefined
            ? count(created.ephemeral_5m_input_tokens) + hour
            : count(usage.cache_creation_input_tokens);
    const found = {
        input: count(usage.input_tokens),
        output: count(usage.output_tokens),
        cacheRead: count(usage.cache_read_input_tokens),
        cacheWrite: written,
        cacheWrite1h: Math.min(hour, written),
    };
    if (found.input + found.output + found.cacheRead + found.cacheWrite === 0) return undefined;
    const stamp = typeof line.timestamp === "string" ? Date.parse(line.timestamp) : Number.NaN;
    return {
        id,
        model,
        time: Number.isNaN(stamp) ? undefined : new Date(stamp),
        session: text(line.sessionId) ?? text(line.session_id),
        ...found,
        sidechain: line.isSidechain === true,
        agentId: text(line.agentId),
    };
}

/** The messages in some lines of a transcript, each once, in the order they first appear: a later line of an id wins. */
export function parseMessages(chunk: string): TranscriptMessage[] {
    const messages = new Map<string, TranscriptMessage>();
    for (const line of chunk.split("\n")) {
        // Most lines are tools' output and the person's words; only an assistant line with usage is worth parsing.
        if (!line.includes('"assistant"') || !line.includes('"usage"')) continue;
        let value: unknown;
        try {
            value = JSON.parse(line);
        } catch {
            continue;
        }
        const message = messageOf(value);
        if (message !== undefined) messages.set(message.id, message);
    }
    return [...messages.values()];
}

export interface TranscriptRead {
    messages: TranscriptMessage[];
    /** Where the next read starts: after the last whole line read. A line still being written is not passed. */
    end: number;
}

/**
 * The messages of a transcript from `offset` on, reading at most `maxBytes`. The offset only moves past whole lines, so a
 * line the writer has not finished is read next time. A file shorter than `offset` was written again, and is read from
 * its start. Throws when the file cannot be read.
 */
export function readTranscript(file: string, offset: number, maxBytes: number): TranscriptRead {
    const fd = openSync(file, "r");
    try {
        const { size } = fstatSync(fd);
        const from = size < offset ? 0 : offset;
        const length = Math.min(size - from, maxBytes);
        if (length <= 0) return { messages: [], end: from };
        const buffer = Buffer.alloc(length);
        let filled = 0;
        while (filled < length) {
            const got = readSync(fd, buffer, filled, length - filled, from + filled);
            if (got === 0) break;
            filled += got;
        }
        const whole = buffer.subarray(0, filled);
        const lastNewline = whole.lastIndexOf(0x0a);
        // A line longer than the whole read cannot be finished by reading more: it is passed.
        if (lastNewline < 0) return { messages: [], end: filled === maxBytes ? from + filled : from };
        return {
            messages: parseMessages(whole.subarray(0, lastNewline + 1).toString("utf8")),
            end: from + lastNewline + 1,
        };
    } finally {
        closeSync(fd);
    }
}
