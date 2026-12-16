// The outer-sandbox entry for Claude Code. Kept out of `src/index.ts` on purpose: these modules use `node:net` for the
// host hook broker, and the CLI's light startup closure imports the adapter's `index.ts`. Never exported from `./`.
export { startClaudeHookBroker } from "./outer-hook-broker.ts";
export type {
    ClaudeHookBrokerOptions,
    ClaudeHookBrokerStats,
    HookRateLimitOptions,
    RunningClaudeHookBroker,
} from "./outer-hook-broker.ts";
export {
    buildClaudeOuterArgs,
    CLAUDE_OUTER_SETTINGS_PIN,
    outerClaudeProtectedPaths,
    prepareClaudeOuterSession,
} from "./outer-session.ts";
export type {
    BuildClaudeOuterArgsInput,
    ClaudeLlmAuth,
    ClaudeOuterSessionOptions,
    OuterClaudeProtectedInput,
    PreparedClaudeOuterSession,
} from "./outer-session.ts";
