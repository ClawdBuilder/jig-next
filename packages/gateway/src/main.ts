#!/usr/bin/env node
// The `jig-gateway` command: the gateway as an MCP server over stdio. Standard output carries the protocol, so everything
// said to a person goes to standard error. `runGatewayMain` is also how another package ships the gateway with
// connectors built in; this package names none.
import type { ConnectorModule, SandboxProvider } from "@clawdbuilder/jig-protocol";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGateway } from "./gateway.ts";
import { createMcpServerFactory } from "./server.ts";

const USAGE =
    "usage: jig-gateway [--config-dir <dir>] [--cwd <dir>] [--agent <name>] [--no-look-approval] [--no-workbench-approval]";

/** The folder an option names. Blank, or a `${...}` placeholder that a client's launcher left as it was, means not set:
 *  resolving either would read `jig.json` from the working folder, which an agent can write. `~` is the home folder. */
function folderOption(value: string | undefined): string | undefined {
    const text = value?.trim() ?? "";
    if (text === "" || /^\$\{[^}]*\}$/.test(text)) return undefined;
    return resolve(text === "~" || text.startsWith("~/") ? join(homedir(), text.slice(2)) : text);
}

const say = (line: string): void => {
    process.stderr.write(`jig-gateway: ${line}\n`);
};

/** What a package that ships the gateway builds into it. */
export interface GatewayMainExtra {
    connectors?: readonly ConnectorModule[];
    /** The default of `GatewayOptions.lookApproval`; `--no-look-approval` turns it off whatever it is. Default true. */
    lookApproval?: boolean;
    /** The default of `GatewayOptions.workbenchApproval`; `--no-workbench-approval` turns it off whatever it is. Default true. */
    workbenchApproval?: boolean;
    /** Optional async setup run after command-line flags are parsed, such as probing the OS sandbox. */
    prepare?: (context: { cwd: string; configDir?: string; agentName?: string }) => Promise<{
        connectors?: readonly ConnectorModule[];
        sandbox?: SandboxProvider;
        onStop?: () => Promise<void>;
        notes?: readonly string[];
    }>;
}

/** Serves the gateway over stdio, as the command line `argv` says, with the connectors `extra` builds in. It returns
 *  once the gateway is listening; the process ends when the client closes its end, or on SIGINT or SIGTERM. */
export async function runGatewayMain(
    argv: readonly string[] = process.argv.slice(2),
    extra: GatewayMainExtra = {},
): Promise<void> {
    const { values } = parseArgs({
        args: [...argv],
        options: {
            "config-dir": { type: "string" },
            cwd: { type: "string" },
            agent: { type: "string" },
            "no-look-approval": { type: "boolean" },
            "no-workbench-approval": { type: "boolean" },
            help: { type: "boolean" },
        },
    });
    if (values.help === true) {
        say(USAGE);
        return;
    }
    const cwd = resolve(values.cwd ?? process.cwd());
    const configDir = folderOption(values["config-dir"]);
    const lookApproval = values["no-look-approval"] === true ? false : extra.lookApproval;
    const workbenchApproval = values["no-workbench-approval"] === true ? false : extra.workbenchApproval;
    const prepared = await extra.prepare?.({
        cwd,
        ...(configDir === undefined ? {} : { configDir }),
        ...(values.agent === undefined ? {} : { agentName: values.agent }),
    });
    const connectors = [...(extra.connectors ?? []), ...(prepared?.connectors ?? [])];
    const gateway = await createGateway({
        cwd,
        ...(configDir === undefined ? {} : { configDir }),
        ...(values.agent === undefined ? {} : { agentName: values.agent }),
        ...(connectors.length === 0 ? {} : { connectors }),
        ...(lookApproval === undefined ? {} : { lookApproval }),
        ...(workbenchApproval === undefined ? {} : { workbenchApproval }),
        ...(prepared?.sandbox === undefined ? {} : { sandbox: prepared.sandbox }),
        ...(prepared?.onStop === undefined ? {} : { onStop: prepared.onStop }),
        ...(prepared?.notes === undefined ? {} : { startupNotes: prepared.notes }),
    });
    for (const note of gateway.notes) say(note);
    const connection = serveStdio(createMcpServerFactory(gateway, gateway.version), {
        onerror: (error) => say(gateway.runtime.redactor.text(error.message)),
    });
    let ending = false;
    const end = (): void => {
        if (ending) return;
        ending = true;
        void Promise.allSettled([connection.close(), gateway.stop()]).then(() => process.exit(0));
    };
    process.on("SIGINT", end);
    process.on("SIGTERM", end);
    // The client closed its end: upstream servers would otherwise keep this process alive.
    process.stdin.once("end", end);
    process.stdin.once("close", end);
}

/**
 * Whether this file is the program Node was started with, also through a link such as npm's. A bundle that holds this
 * module has another name, so it never starts a second gateway beside its own entry.
 */
function startedDirectly(): boolean {
    const started = process.argv[1];
    const here = fileURLToPath(import.meta.url);
    if (started === undefined || !/[\\/]main\.ts$/.test(here)) return false;
    try {
        return started === here || realpathSync(started) === here;
    } catch {
        return false;
    }
}

if (startedDirectly()) {
    runGatewayMain().catch((error: unknown) => {
        say(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
}
