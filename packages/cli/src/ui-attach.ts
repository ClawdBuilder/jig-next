// `jig ui` with a daemon running: the daemon hosts the workbench, so `jig ui` asks it over its control socket for a
// fresh one-time address, has it open the browser, and ends. It attaches only to the daemon of the same state folder,
// the same `jig.json` folder, the same protocol and the same version: a daemon that shows another `jig.json`, or runs
// other code, would show the wrong world, so `jig ui` says so and exits 1 instead. With no daemon it returns
// undefined and the standalone workbench starts, as before. The client (`node:net`) is loaded only when the daemon's
// files say one runs.
//
// The full address opens the workbench, so it is printed only when asked for (`--print`, `--json`).
import { DAEMON_PROTOCOL, daemonFileStatus } from "@clawdbuilder/jig-daemon/files";
import { booleanFlag } from "./args.ts";
import type { ParsedArgs } from "./args.ts";
import type { CliContext } from "./context.ts";
import { messageOf } from "./errors.ts";
import { literal, say, warn, writeJson } from "./output.ts";
import { CLI_VERSION } from "./version.ts";

const loadClient = () => import("@clawdbuilder/jig-daemon/client");

function refuse(ctx: CliContext, message: string): number {
    warn(ctx.io, `error: ${message}`);
    return 1;
}

/** The exit code once attached, or refused; undefined when no daemon runs and the standalone workbench should start. */
export async function attachToDaemon(ctx: CliContext, args: ParsedArgs): Promise<number | undefined> {
    const found = daemonFileStatus(ctx.stateDir);
    if (found.status === "none" || found.status === "stale") return undefined;
    if (found.status === "starting") {
        return refuse(
            ctx,
            `a Jig daemon (pid ${found.lock.pid}) is starting. Run \`jig-v2 ui\` again in a moment, or \`jig-v2 ui --standalone\``,
        );
    }
    const client = await loadClient();
    let daemon: Awaited<ReturnType<typeof client.connectDaemon>>;
    try {
        daemon = await client.connectDaemon(ctx.stateDir, { timeoutMs: 1000 });
    } catch (error) {
        // It stopped in the meantime.
        if (error instanceof client.DaemonClientError && error.code === "no-daemon") return undefined;
        return refuse(
            ctx,
            `${messageOf(error)}. If it is stuck, run \`jig-v2 daemon stop --force\`; or run \`jig-v2 ui --standalone\``,
        );
    }
    const { hello } = daemon;
    if (hello.protocol !== DAEMON_PROTOCOL || hello.cliVersion !== CLI_VERSION) {
        return refuse(
            ctx,
            `the running Jig daemon is jig ${hello.cliVersion} (protocol ${hello.protocol}), and this is jig ${CLI_VERSION} (protocol ${DAEMON_PROTOCOL}). Run \`jig-v2 daemon restart\`, or \`jig-v2 ui --standalone\``,
        );
    }
    if (hello.stateDir !== ctx.stateDir) {
        return refuse(ctx, `the Jig daemon here serves the state folder ${hello.stateDir}, not ${ctx.stateDir}`);
    }
    if (hello.configDir !== ctx.configDir) {
        return refuse(
            ctx,
            `a Jig daemon serves the settings in ${hello.configDir}, not ${ctx.configDir}. Stop it (\`jig-v2 daemon stop\`) and start it with these settings, or run \`jig-v2 ui --standalone\``,
        );
    }
    const open = !booleanFlag(args, "no-open");
    const minted = await daemon.mintBootUrl({ open }).catch((error: unknown) => error as Error);
    if (minted instanceof Error) return refuse(ctx, messageOf(minted));
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, {
            schema: 1,
            url: minted.url,
            port: hello.port,
            opened: minted.opened,
            daemon: { pid: hello.pid },
        });
        return 0;
    }
    say(ctx.io, `Jig workbench: ${minted.origin} (served by the Jig daemon, pid ${hello.pid})`, "title");
    if (open) say(ctx.io, minted.opened ? "Opened in your browser." : "No browser could be opened.");
    if (booleanFlag(args, "print")) {
        literal(ctx.io, `One-time address (works once, for five minutes): ${minted.url}`);
    } else if (!minted.opened) {
        say(ctx.io, "Run `jig-v2 ui --print` for a one-time address to open yourself.");
    }
    return 0;
}
