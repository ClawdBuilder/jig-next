// `jig serve`: the Jig daemon for this state folder (`@clawdbuilder/jig-daemon`, loaded here with `import()`). In the
// foreground it runs until SIGINT, SIGTERM or SIGHUP (the terminal closed), like `jig ui`: a daemon that outlives its
// terminal is `jig daemon start`'s job, which runs this with `--daemon-child` in a session of its own. That child stops on
// SIGINT and SIGTERM, ignores SIGHUP, and tells its parent once, over IPC, that it is ready or why it is not.
//
// The signals are listened for before anything else, so a stop while it starts still removes every file it made.
import { createClaudeCodeLauncher, LAUNCHER_AGENT } from "@clawdbuilder/jig-claude-code";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { parseDaemonSection } from "@clawdbuilder/jig-daemon/files";
import { booleanFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext, DaemonChildMessage, UiModule } from "../context.ts";
import { messageOf, UsageError } from "../errors.ts";
import { say, warn, writeJson } from "../output.ts";
import { mergedSection } from "../settings.ts";
import { waitForStop } from "../stop-signals.ts";
import { gatewayEntry } from "../ui-connection-test.ts";
import { createUiSource } from "../ui-source.ts";
import { CLI_VERSION } from "../version.ts";

const loadUi = (): Promise<UiModule> => import("@clawdbuilder/jig-ui");
const loadDaemon = () => import("@clawdbuilder/jig-daemon");

/** `--port`, a whole number from 0 to 65535, or undefined. */
export function portFlag(args: ParsedArgs): number | undefined {
    const text = stringFlag(args, "port");
    if (text === undefined) return undefined;
    const port = /^\d{1,5}$/.test(text) ? Number(text) : Number.NaN;
    if (!(port >= 0 && port <= 65_535))
        throw new UsageError(`--port must be a whole number from 0 to 65535, not "${text}"`);
    return port;
}

/** Tells the parent once, then lets go of the channel so that the parent can exit. */
function toParent(message: DaemonChildMessage): void {
    const send = process.send?.bind(process);
    if (send === undefined || !process.connected) return;
    send(message, undefined, undefined, () => {
        if (process.connected) process.disconnect?.();
    });
}

const ignore = (): void => {};

export async function serveCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const child = booleanFlag(args, "daemon-child");
    const stop = waitForStop(ctx.signal, child ? ["SIGINT", "SIGTERM"] : undefined);
    // A daemon in a session of its own has no terminal to lose; a SIGHUP is not a reason to stop.
    if (child) process.on("SIGHUP", ignore);
    const tell = child ? (ctx.sendToParent ?? toParent) : undefined;
    const fail = (message: string): number => {
        warn(ctx.io, `error: ${message}`);
        tell?.({ error: message });
        return 1;
    };
    try {
        let port: number | undefined;
        try {
            port = portFlag(args);
        } catch (error) {
            tell?.({ error: messageOf(error) });
            throw error;
        }
        const jig = loadPolicyConfig({ file: ctx.configFile.file });
        const { settings, problems } = parseDaemonSection(mergedSection(jig, "daemon"));
        if (problems.length > 0) return fail(`the daemon section of jig.json is not right: ${problems.join("; ")}`);
        const daemon = await loadDaemon();
        // The program that polls watches. Found now: the daemon never looks for code to run later.
        const watchEntry = ctx.gatewayEntry ?? gatewayEntry();
        let running: Awaited<ReturnType<typeof daemon.startDaemon>>;
        try {
            running = await daemon.startDaemon({
                stateDir: ctx.stateDir,
                configDir: ctx.configDir,
                cliVersion: CLI_VERSION,
                settings,
                ...(port === undefined ? {} : { port }),
                loadUi: ctx.loadUi ?? loadUi,
                source: (ui) => createUiSource(ctx, ui),
                // No opener is looked for in the folder the command was run in, which an agent may write to.
                openUrl: (ui, url) => ui.openBrowserUrl(url, { env: ctx.env, agentFolders: [ctx.cwd] }),
                // Loaded with the daemon, so an upgrade under a running daemon never leaves it without its launcher.
                // It reads `agents.claude-code` in jig.json again at every start.
                launchers: {
                    [LAUNCHER_AGENT]: createClaudeCodeLauncher({
                        configDir: ctx.configDir,
                        stateDir: ctx.stateDir,
                        home: ctx.home,
                    }),
                },
                runHost: { env: ctx.env, startCwd: ctx.cwd, home: ctx.home },
                ...(watchEntry === undefined ? {} : { watchEntry }),
            });
        } catch (error) {
            if (error instanceof daemon.DaemonStartError) return fail(error.message);
            tell?.({ error: messageOf(error) });
            throw error;
        }
        const { pid, origin, port: listening } = running.state;
        if (tell !== undefined) tell({ ready: true, origin, port: listening, pid });
        else if (booleanFlag(args, "json")) {
            writeJson(ctx.io, { schema: 1, pid, origin, port: listening, stateDir: ctx.stateDir });
        } else {
            say(ctx.io, `Jig daemon (pid ${pid}): the workbench is at ${origin}`);
            say(ctx.io, "Run `jig ui` to open it. Press Ctrl+C to stop.");
        }
        await Promise.race([stop.promise, running.stopped]);
        await running.stop("signal");
        return 0;
    } finally {
        stop.dispose();
        if (child) process.off("SIGHUP", ignore);
    }
}
