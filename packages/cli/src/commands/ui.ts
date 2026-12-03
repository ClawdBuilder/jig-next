// `jig ui`: the browser workbench. The workbench (`@clawdbuilder/jig-ui`, which brings `node:http`) is loaded here and
// only here, when the command runs, so no other command pays for it. While it runs it tells the gateways, in the state
// folder, that it is open, so that an approval question can wait here for the person's passkey. It runs until SIGINT,
// SIGTERM, SIGHUP (the terminal closed) or the `signal` it was given, then stops the server, which takes that note away,
// and exits 0.
import { booleanFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { say, writeJson } from "../output.ts";
import { createUiSource } from "../ui-source.ts";

/** Resolves when the person stops the command, or the caller aborts it. */
function untilStopped(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
        const stop = (): void => {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            process.off("SIGHUP", stop);
            signal?.removeEventListener("abort", stop);
            resolve();
        };
        if (signal?.aborted === true) {
            stop();
            return;
        }
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        process.once("SIGHUP", stop);
        signal?.addEventListener("abort", stop, { once: true });
    });
}

export async function uiCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const ui = await import("@clawdbuilder/jig-ui");
    const open = !booleanFlag(args, "no-open");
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
                say(ctx.io, (await server.opened) ? "Opened in your browser." : "Open the address in your browser.");
            }
            say(ctx.io, "The address works once, for five minutes. Press Ctrl+C to stop.");
        }
        await untilStopped(ctx.signal);
    } finally {
        await server.close();
    }
    return 0;
}
