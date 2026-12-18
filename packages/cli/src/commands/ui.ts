// `jig ui`: the browser workbench. The workbench (`@clawdbuilder/jig-ui`, which brings `node:http`) is loaded here and
// only here, when the command runs, so no other command pays for it. While it runs it tells the gateways, in the state
// folder, that it is open, so that an approval question can wait here for the person's passkey. It runs until SIGINT,
// SIGTERM, SIGHUP (the terminal closed) or the `signal` it was given, then stops the server, which takes that note away,
// and exits 0.
//
// The signals are listened for before anything else happens: a Ctrl+C while the workbench loads, while it starts, or while
// a browser opens must still stop the server and take the note away, never kill the process with the note left behind.
//
// When a Jig daemon (`jig serve`) runs for this state folder, `jig ui` asks it for a fresh address instead and ends:
// see `ui-attach.ts`. `--standalone` starts a workbench of its own all the same.
import { booleanFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext, UiModule } from "../context.ts";
import { literal, say, writeJson } from "../output.ts";
import { waitForStop } from "../stop-signals.ts";
import { attachToDaemon } from "../ui-attach.ts";
import { createUiSource } from "../ui-source.ts";

const loadUi = (): Promise<UiModule> => import("@clawdbuilder/jig-ui");

export async function uiCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const stop = waitForStop(ctx.signal);
    try {
        // A daemon of this state folder already hosts the workbench: it opens a new address, and this ends at once.
        if (!booleanFlag(args, "standalone")) {
            const attached = await attachToDaemon(ctx, args);
            if (attached !== undefined) return attached;
        }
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
                literal(ctx.io, `Jig workbench: ${server.url}`, "title");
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
