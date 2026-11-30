// The program Claude Code runs for each hook event: standard input in, at most one line of JSON out. It is bundled to
// `dist/jig-hook.mjs`. Nothing may end it without an answer, so every unexpected error prints a refusal.
import { blocked, handleHook } from "./hook-runtime.ts";
import type { HookResult } from "./hook-runtime.ts";

function answer({ stdout, exitCode }: HookResult): void {
    process.exitCode = exitCode;
    if (stdout !== undefined) process.stdout.write(`${stdout}\n`);
}

async function main(): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    answer(handleHook(Buffer.concat(chunks).toString("utf8")));
}

// An answer that cannot be written leaves only the exit code: 2 blocks the call.
process.stdout.on("error", () => process.exit(2));
main().catch((error: unknown) => answer(blocked(error)));
