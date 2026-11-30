#!/usr/bin/env node
// The `jig-v2` command.
import { runCli } from "./run.ts";

// A reader that stops early, such as `head`, closes the pipe: that is not a failure.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    process.exit();
});

process.exitCode = await runCli(process.argv.slice(2));
