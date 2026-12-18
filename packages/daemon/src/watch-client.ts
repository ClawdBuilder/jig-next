// What a gateway hands its runtime as the place where watches live (`WatchBackend`): the daemon of the same state folder.
// Reading them is reading files, and needs no daemon; starting, stopping and resuming one goes over its socket. No HTTP, and
// none of the daemon's server or the workbench is loaded here (`watch-client.test.ts`).
//
// A gateway and the daemon may be of different versions: an agent's plugin and the CLI are updated apart. So what counts is
// that the daemon has the method and speaks the same watch protocol, not that they are the same. The daemon must read the
// same `jig.json`: by another one the watch would be judged by other rules than the call that started it.
import path from "node:path";
import { WATCH_PROTOCOL } from "@clawdbuilder/jig-protocol";
import type { WatchBackend, WatchFilter, WatchInfo } from "@clawdbuilder/jig-protocol";
import { connectDaemon, DaemonClientError } from "./client.ts";
import type { DaemonClient } from "./client.ts";
import { daemonFileStatus } from "./files.ts";
import { readWatchRecord, readWatchRecords, watchInfo } from "./watches-files.ts";
import type { HelloReply } from "./wire.ts";

export interface WatchBackendOptions {
    stateDir: string;
    /** The folder of the `jig.json` the gateway judges by. */
    configDir: string;
    /** How long a request may take. Default: 2 s, and 30 s for a start or a resume. */
    timeoutMs?: number;
}

/** Why this daemon cannot keep watches for a caller with these settings, in words a person acts on, or undefined. */
export function watchesProblem(hello: HelloReply, configDir: string): string | undefined {
    if (!(hello.methods ?? []).includes("watches.start") || hello.watchProtocol !== WATCH_PROTOCOL) {
        return `the running daemon (jig ${hello.cliVersion}) cannot keep watches for this version of Jig. Run \`jig-v2 daemon restart\`, or update the agent's Jig plugin`;
    }
    if (path.resolve(hello.configDir) !== path.resolve(configDir)) {
        return `the Jig daemon reads the settings in ${hello.configDir}, not ${configDir}. Stop it (\`jig-v2 daemon stop\`) and start it with these settings`;
    }
    return undefined;
}

const matches = (watch: WatchInfo, filter: WatchFilter): boolean =>
    (filter.status === undefined || watch.status === filter.status) &&
    (filter.ticket === undefined || watch.ticket === filter.ticket) &&
    (filter.sessionId === undefined || watch.sessionId === filter.sessionId);

/** The daemon, checked. Rejects with a plain sentence when there is none to ask. */
async function connect(options: WatchBackendOptions): Promise<DaemonClient> {
    let daemon: DaemonClient;
    try {
        const { timeoutMs } = options;
        daemon = await connectDaemon(options.stateDir, timeoutMs === undefined ? {} : { timeoutMs });
    } catch (error) {
        if (!(error instanceof DaemonClientError) || error.code !== "no-daemon") throw error;
        throw new Error("no Jig daemon runs, and it is what keeps watches. Start it with `jig-v2 daemon start`", {
            cause: error,
        });
    }
    const problem = watchesProblem(daemon.hello, options.configDir);
    if (problem !== undefined) throw new Error(problem);
    return daemon;
}

export function daemonWatchBackend(options: WatchBackendOptions): WatchBackend {
    const { stateDir } = options;
    return {
        async start(request) {
            const { kind, spec, timeoutMinutes, stallMinutes, labels } = request;
            const daemon = await connect(options);
            return daemon.watches.start({
                kind,
                spec,
                ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
                ...(stallMinutes === undefined ? {} : { stallMinutes }),
                labels,
            });
        },
        list: async (filter = {}) =>
            readWatchRecords(stateDir)
                .map(watchInfo)
                .filter((watch) => matches(watch, filter)),
        get: async (id) => {
            const record = readWatchRecord(stateDir, id);
            return record === undefined ? undefined : watchInfo(record);
        },
        stop: async (id) => (await (await connect(options)).watches.stop(id)).changed,
        resume: async (id) => (await (await connect(options)).watches.resume(id)).changed,
        problem: () =>
            daemonFileStatus(stateDir).status === "running"
                ? undefined
                : "no Jig daemon runs, so nothing is polled until `jig-v2 daemon start`",
    };
}
