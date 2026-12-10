// `jig ui`: the browser workbench. The workbench (`@clawdbuilder/jig-ui`, which brings `node:http`) is loaded here and
// only here, when the command runs, so no other command pays for it. While it runs it tells the gateways, in the state
// folder, that it is open, so that an approval question can wait here for the person's passkey. It runs until SIGINT,
// SIGTERM, SIGHUP (the terminal closed) or the `signal` it was given, then stops the server, which takes that note away,
// and exits 0.
//
// The signals are listened for before anything else happens: a Ctrl+C while the workbench loads, while it starts, or while
// a browser opens must still stop the server and take the note away, never kill the process with the note left behind.
import { booleanFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext, UiModule } from "../context.ts";
import { say, writeJson } from "../output.ts";
import { createUiSource } from "../ui-source.ts";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** A stop request, listened for from the moment it is made. */
interface StopRequest {
    /** Resolves when the person stops the command, or the caller aborts it. */
    readonly promise: Promise<void>;
    /** Stops listening. Until then a second signal is taken in, not left to Node, which would kill the process. */
    dispose(): void;
}

function waitForStop(signal: AbortSignal | undefined): StopRequest {
    let resolveStop: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
        resolveStop = resolve;
    });
    const stop = (): void => resolveStop();
    for (const name of SIGNALS) process.on(name, stop);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted === true) stop();
    return {
        promise,
        dispose() {
            for (const name of SIGNALS) process.off(name, stop);
            signal?.removeEventListener("abort", stop);
        },
    };
}

const loadUi = (): Promise<UiModule> => import("@clawdbuilder/jig-ui");

export async function uiCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const stop = waitForStop(ctx.signal);
    try {
        const ui = await (ctx.loadUi ?? loadUi)();
        const open = !booleanFlag(args, "no-open");
        // A stop that came while this starts is acted on once the server is up, so that it is closed, never left running.
        const server = await ui.startUi({
            source: createUiSource(ctx, ui),
            // Approval questions from the gateways of this state folder wait in this workbench while it is open.
            approvals: { stateDir: ctx.stateDir },
            open,
            // No opener is looked for in the folder the command was run in, which an agent may write to.
            opener: (url) => ui.openBrowserUrl(url, { env: ctx.env, agentFolders: [ctx.cwd] }),
        });
        try {
            if (booleanFlag(args, "json")) {
                writeJson(ctx.io, { schema: 1, url: server.url, port: server.port, opened: await server.opened });
            } else {
                say(ctx.io, `Jig workbench: ${server.url}`);
                if (open) {
                    say(
                        ctx.io,
                        (await server.opened) ? "Opened in your browser." : "Open the address in your browser.",
                    );
                }
                say(ctx.io, "The address works once, for five minutes. Press Ctrl+C to stop.");
            }
            await stop.promise;
        } finally {
            await server.close();
        }
    } finally {
        stop.dispose();
    }
    return 0;
}
