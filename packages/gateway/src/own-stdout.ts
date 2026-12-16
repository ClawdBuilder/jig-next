// Standard output that carries a protocol, for the two modes of the gateway whose lines another program reads. A connector is
// other people's code in the same process, and one `console.log` of it would be read as a line of ours, so the stream is
// taken: what anyone else writes goes nowhere. It is not sent to standard error either, since nobody cleaned it.
import type { Writable } from "node:stream";

export interface OwnStdout {
    /** Writes one value as a line of JSON. Resolves when it was handed on, also when the reader is gone. */
    line(value: unknown): Promise<void>;
    /** Gives the stream back. */
    release(): void;
}

export function ownStdout(stream: Writable = process.stdout): OwnStdout {
    const given = stream.write;
    const nothing = (_chunk: unknown, encoding?: unknown, done?: unknown): boolean => {
        const callback = typeof encoding === "function" ? encoding : done;
        if (typeof callback === "function") queueMicrotask(() => callback());
        return true;
    };
    stream.write = nothing as typeof stream.write;
    // A reader that ended first is not a crash.
    const ignored = (): void => {};
    stream.on("error", ignored);
    return {
        line: (value) =>
            new Promise((resolve) => {
                given.call(stream, `${JSON.stringify(value)}\n`, "utf8", () => resolve());
            }),
        release() {
            stream.write = given;
            stream.off("error", ignored);
        },
    };
}
