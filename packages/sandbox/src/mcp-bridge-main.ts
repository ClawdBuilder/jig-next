// Zero-dependency stdio <-> Unix-socket bridge for the outer sandbox's MCP gateway. It writes only bridged bytes to
// stdout and reports its own errors on stderr. Usage: jig-mcp-bridge --socket <path> (or JIG_MCP_SOCKET).
import { writeSync } from "node:fs";
import net from "node:net";

function report(message: string): void {
    try {
        writeSync(2, `jig-mcp-bridge: ${message}\n`);
    } catch {
        // Nothing else to report with.
    }
}

function fail(message: string, code = 1): never {
    report(message);
    process.exit(code);
}

function socketPathFrom(argv: readonly string[]): string | undefined {
    let socketPath = process.env.JIG_MCP_SOCKET;
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === "--socket") {
            const value = argv[index + 1];
            if (value === undefined || value === "") fail("--socket needs a path", 2);
            socketPath = value;
            index++;
            continue;
        }
        fail(`unexpected argument: ${arg ?? ""}`, 2);
    }
    return socketPath === undefined || socketPath === "" ? undefined : socketPath;
}

function main(): void {
    const socketPath = socketPathFrom(process.argv.slice(2));
    if (socketPath === undefined) fail("missing socket path (--socket or JIG_MCP_SOCKET)", 2);
    const socket = net.connect(socketPath);
    let connected = false;
    let stdinEnded = false;
    let finished = false;

    const finish = (code: number): void => {
        if (finished) return;
        finished = true;
        process.exitCode = code;
        socket.destroy();
        process.stdin.destroy();
    };

    socket.on("connect", () => {
        connected = true;
        process.stdin.pipe(socket);
        socket.pipe(process.stdout, { end: false });
        if (stdinEnded) socket.end();
    });
    socket.on("error", (error) => {
        // A refusal before connect and a broken pipe both fail the bridge with a plain reason on stderr.
        report(error.message);
        finish(1);
    });
    socket.on("close", () => {
        if (finished) return;
        finish(stdinEnded ? 0 : 1);
    });
    process.stdin.on("end", () => {
        stdinEnded = true;
        if (connected) socket.end();
        else finish(1);
    });
    process.stdin.on("error", (error) => {
        report(error.message);
        finish(1);
    });
    process.stdout.on("error", () => finish(1));
}

main();
