// Reading what an agent writes, as it writes it. The agent writes straight to a file the daemon opened for it, so a
// daemon that stops or dies loses nothing; a new one reads the file again from the start. Lines are read by byte offset
// and only whole ones are handed on: a line still being written waits for its end, and the cut last line of a killed
// agent is never read. A line longer than the cap is passed over to its end without being kept, and counted.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

/** The longest line read. Past it, the line is skipped. */
export const MAX_STREAM_LINE_BYTES = 8 * 1024 * 1024;
const CHUNK = 1024 * 1024;
/** The most read in one go, so one busy agent does not hold the daemon up. */
const MAX_READ_PER_CALL = 32 * 1024 * 1024;

export class StreamTail {
    private readonly file: string;
    private readonly maxLine: number;
    private fd: number | undefined;
    private offset = 0;
    private pending: Buffer[] = [];
    private pendingBytes = 0;
    private skipping = false;
    /** Lines passed over for being too long. */
    skipped = 0;

    constructor(file: string, maxLine: number = MAX_STREAM_LINE_BYTES) {
        this.file = file;
        this.maxLine = maxLine;
    }

    /** How many bytes the file holds, as far as it has been read. */
    get size(): number {
        return this.offset;
    }

    /** The file's size now, read or not. */
    fileSize(): number {
        const fd = this.open();
        return fd === undefined ? 0 : fstatSync(fd).size;
    }

    private open(): number | undefined {
        if (this.fd !== undefined) return this.fd;
        try {
            this.fd = openSync(
                this.file,
                constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
            );
        } catch {
            return undefined;
        }
        return this.fd;
    }

    /** Reads what was added since the last call and hands on each whole line. `all`: until the end, however much. */
    read(onLine: (line: string) => void, all = false): void {
        const fd = this.open();
        if (fd === undefined) return;
        const buffer = Buffer.allocUnsafe(CHUNK);
        let read = 0;
        while (all || read < MAX_READ_PER_CALL) {
            const count = readSync(fd, buffer, 0, CHUNK, this.offset);
            if (count === 0) break;
            this.offset += count;
            read += count;
            this.take(buffer.subarray(0, count), onLine);
        }
    }

    private take(chunk: Buffer, onLine: (line: string) => void): void {
        let start = 0;
        for (let end = chunk.indexOf(10, start); end >= 0; end = chunk.indexOf(10, start)) {
            const part = chunk.subarray(start, end);
            start = end + 1;
            if (this.skipping) {
                this.skipping = false;
                continue;
            }
            if (this.pendingBytes + part.length > this.maxLine) {
                this.drop();
                continue;
            }
            const line = Buffer.concat([...this.pending, part]).toString("utf8");
            this.pending = [];
            this.pendingBytes = 0;
            onLine(line);
        }
        if (this.skipping || start >= chunk.length) return;
        const rest = chunk.subarray(start);
        if (this.pendingBytes + rest.length > this.maxLine) {
            this.drop();
            this.skipping = true;
            return;
        }
        this.pending.push(Buffer.from(rest));
        this.pendingBytes += rest.length;
    }

    private drop(): void {
        this.pending = [];
        this.pendingBytes = 0;
        this.skipped++;
    }

    close(): void {
        if (this.fd === undefined) return;
        try {
            closeSync(this.fd);
        } catch {
            // Closed already.
        }
        this.fd = undefined;
    }
}
