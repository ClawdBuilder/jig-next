// One run of the command line, from its arguments to its exit code. It never ends the process and never throws.
import { COMMAND_FLAGS, booleanFlag, parseCliArgs, stringFlag, unknownCommand } from "./args.ts";
import type { ParsedArgs } from "./args.ts";
import { daemonCommand } from "./commands/daemon.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { lensCommand } from "./commands/lens.ts";
import { pinCommand } from "./commands/pin.ts";
import { runsCommand } from "./commands/runs.ts";
import { runOuterCommand } from "./commands/run.ts";
import { serveCommand } from "./commands/serve.ts";
import { setupCommand } from "./commands/setup.ts";
import { skillsCommand } from "./commands/skills.ts";
import { statusCommand } from "./commands/status.ts";
import { uiCommand } from "./commands/ui.ts";
import { usageCommand } from "./commands/usage.ts";
import { watchesCommand } from "./commands/watches.ts";
import { workCommand } from "./commands/work.ts";
import { createContext, createIo } from "./context.ts";
import type { CliContext, CliIo, CliOptions } from "./context.ts";
import { messageOf, UsageError } from "./errors.ts";
import { helpFor } from "./help.ts";
import { literal, say, warn, writeJson } from "./output.ts";
import { CLI_NAME, CLI_VERSION } from "./version.ts";

type Command = (ctx: CliContext, args: ParsedArgs) => Promise<number>;

const COMMANDS: Readonly<Record<string, Command>> = {
    doctor: doctorCommand,
    setup: setupCommand,
    status: statusCommand,
    lens: lensCommand,
    usage: usageCommand,
    skills: skillsCommand,
    pin: pinCommand,
    ui: uiCommand,
    serve: serveCommand,
    daemon: daemonCommand,
    work: workCommand,
    runs: runsCommand,
    watches: watchesCommand,
    run: runOuterCommand,
};

/** The command that help is asked about: `jig help <cmd>` or `jig <cmd> --help`. */
function topicOf({ command, positionals }: ParsedArgs): string | undefined {
    if (command !== "help") return command;
    const [topic, action] = positionals;
    if (topic !== undefined && !Object.hasOwn(COMMAND_FLAGS, topic)) throw unknownCommand(topic);
    if (action !== undefined && !(topic === "skills" && action === "sync")) {
        throw new UsageError(`unexpected argument "${action}"`);
    }
    return topic;
}

async function dispatch(args: ParsedArgs, options: CliOptions, io: CliIo): Promise<number> {
    if (booleanFlag(args, "version")) {
        if (booleanFlag(args, "json")) writeJson(io, { schema: 1, name: CLI_NAME, version: CLI_VERSION });
        else say(io, `jig ${CLI_VERSION}`);
        return 0;
    }
    const run = args.command === undefined ? undefined : COMMANDS[args.command];
    if (run === undefined || booleanFlag(args, "help")) {
        const lines = helpFor(topicOf(args), io.outDisplay?.width).split("\n");
        for (const [i, line] of lines.entries()) {
            const title =
                i === 0 ||
                (i > 0 &&
                    lines[i - 1] === "" &&
                    line &&
                    !line.startsWith(" ") &&
                    (line.endsWith(":") || lines[i + 1]?.startsWith(" ")));
            literal(io, line, title ? "title" : undefined);
        }
        return 0;
    }
    return run(createContext({ ...options, io }, stringFlag(args, "config-dir")), args);
}

/** Exits with 0 when done, 1 when something is wrong or failed, and 2 when the command was not written correctly. */
export async function runCli(argv: readonly string[], options: CliOptions = {}): Promise<number> {
    const io = createIo(options.io, options.env);
    try {
        return await dispatch(parseCliArgs(argv), options, io);
    } catch (error) {
        warn(io, `jig: ${messageOf(error)}`);
        if (!(error instanceof UsageError)) return 1;
        const command = argv[0];
        const topic = command && Object.hasOwn(COMMAND_FLAGS, command) && command !== "help" ? ` ${command}` : "";
        warn(io, `Run \`jig-v2 help${topic}\` for options and examples.`);
        return 2;
    }
}
