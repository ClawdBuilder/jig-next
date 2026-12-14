// What the `Stop`, `SubagentStop` and `SessionEnd` events do: record what the session's model messages cost. They say
// nothing to Claude Code, never refuse and never fail: a hook that printed or exited with an error here could hold up an
// agent that has finished its work.
import { basename, isAbsolute } from "node:path";
import { loadPolicyConfig, priceTable, resolveConfigFile, stateDir, usagePricesOf } from "@clawdbuilder/jig-policy";
import type { PriceTable } from "@clawdbuilder/jig-policy";
import { folderOption } from "./protected.ts";
import type { HookPayload } from "./translate.ts";
import { subagentTranscripts, syncSession } from "./usage-sync.ts";
import type { TranscriptSource } from "./usage-sync.ts";

export const USAGE_EVENTS: ReadonlySet<string> = new Set(["Stop", "SubagentStop", "SessionEnd"]);

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** A transcript's path as Claude Code gives it: absolute, and a `.jsonl` file. */
function transcriptOf(value: unknown): string | undefined {
    const path = text(value);
    return path !== undefined && isAbsolute(path) && path.endsWith(".jsonl") ? path : undefined;
}

/** The prices in force: the defaults and what `jig.json` adds. A settings file that cannot be read leaves the defaults. */
function priceTableFor(env: NodeJS.ProcessEnv, home: string): PriceTable {
    try {
        const explicitDir = folderOption(env.CLAUDE_PLUGIN_OPTION_JIG_CONFIG_DIR, home);
        const resolved = resolveConfigFile({ ...(explicitDir === undefined ? {} : { explicitDir }), env });
        return priceTable(usagePricesOf(loadPolicyConfig({ file: resolved.file })).overrides);
    } catch {
        return priceTable();
    }
}

/**
 * Records what the session has used since the last time it was looked at. A session's end and a turn's end read the
 * session's transcript and its subagents' folder; a subagent's end reads that subagent's transcript alone, as the others
 * may still be writing.
 */
export function recordUsage(
    payload: HookPayload,
    options: { env: NodeJS.ProcessEnv; home: string; now: () => Date },
): void {
    try {
        const transcript = transcriptOf(payload.transcript_path);
        const session =
            text(payload.session_id) ?? (transcript === undefined ? undefined : basename(transcript, ".jsonl"));
        if (session === undefined) return;
        const sources: TranscriptSource[] = [];
        if (payload.hook_event_name === "SubagentStop") {
            const own = transcriptOf(payload.agent_transcript_path);
            const kind = text(payload.agent_type) ?? text(payload.agent_id);
            if (own !== undefined) sources.push({ file: own, ...(kind === undefined ? {} : { subagent: kind }) });
            else if (transcript !== undefined) sources.push(...subagentTranscripts(transcript));
        } else if (transcript !== undefined) {
            sources.push({ file: transcript }, ...subagentTranscripts(transcript));
        }
        if (sources.length === 0) return;
        const { env, home, now } = options;
        syncSession(session, sources, {
            stateDir: stateDir(env),
            table: priceTableFor(env, home),
            env,
            now,
            write: true,
        });
    } catch {
        // Counting is best effort: the offsets only move after a record is written, so the next hook counts it.
    }
}
