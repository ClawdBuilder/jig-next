// Starting one agent: its prompt in a private file given on standard input, its output and errors straight into files
// of the secret `run-streams` folder, in a process group of its own that outlives the daemon. Nothing is piped, so the
// agent never depends on the daemon to read what it writes. Every file is new (O_EXCL) and never a link (O_NOFOLLOW).
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { createRedactor, oneLine, privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import type { LaunchCommand, RunEvent } from "@clawdbuilder/jig-protocol";
import { RUN_STREAMS_DIR, runStreamFiles } from "./runs-files.ts";

const NEW_FILE = constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

function writeNew(file: string, text: string): void {
    const fd = openSync(file, constants.O_WRONLY | NEW_FILE, 0o600);
    try {
        const bytes = Buffer.from(text, "utf8");
        let written = 0;
        while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written);
    } finally {
        closeSync(fd);
    }
}

export interface SpawnInput {
    stateDir: string;
    runId: string;
    cwd: string;
    prompt: string;
    command: LaunchCommand;
    env: Record<string, string>;
}

/** Starts the agent. The child is detached (its own session and process group, so pid = group id) and unreferenced:
 *  the daemon can stop without waiting for it, and it keeps running. */
export function spawnAgent(input: SpawnInput): ChildProcess {
    privateDirIn(input.stateDir, RUN_STREAMS_DIR);
    const files = runStreamFiles(input.stateDir, input.runId);
    writeNew(files.prompt, input.prompt);
    const opened: number[] = [];
    try {
        opened.push(openSync(files.prompt, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)));
        opened.push(openSync(files.stream, constants.O_WRONLY | constants.O_APPEND | NEW_FILE, 0o600));
        opened.push(openSync(files.stderr, constants.O_WRONLY | constants.O_APPEND | NEW_FILE, 0o600));
        const child = spawn(input.command.file, [...input.command.args], {
            cwd: input.cwd,
            env: input.env,
            detached: true,
            stdio: opened,
            windowsHide: true,
        });
        child.unref();
        return child;
    } finally {
        // The child has its own copies; the daemon keeps none open.
        for (const fd of opened) closeSync(fd);
    }
}

/** What the agent last said and its errors, redacted again here and cut to one line each, in the secret folder. */
export function writeSummary(stateDir: string, runId: string, result: RunEvent | undefined): void {
    if (result === undefined) return;
    const redact = createRedactor();
    const line = (text: string): string => oneLine(redact.text(text), 500);
    const summary = result.summary === undefined ? undefined : line(result.summary);
    const errors = (result.errors ?? []).slice(0, 20).map(line);
    if (summary === undefined && errors.length === 0) return;
    replacePrivateFile(
        runStreamFiles(stateDir, runId).summary,
        `${JSON.stringify({ version: 1, runId, ...(summary === undefined ? {} : { summary }), errors }, null, 4)}\n`,
    );
}
