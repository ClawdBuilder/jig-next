// Jig's adapter for Claude Code: the `AgentAdapter` contract of the protocol, put together from the parts.
import { join } from "node:path";
import type { AgentAdapter } from "@clawdbuilder/jig-protocol";
import { doctor } from "./doctor.ts";
import { detectClaudeCode, homeOf, runProgram } from "./install.ts";
import type { ProgramRunner } from "./install.ts";
import { claudeConfigDir } from "./protected.ts";
import { AGENT_NAME, applySetup, planSetup, removeSetup } from "./setup.ts";
import { syncSkillsInto } from "./skills.ts";

export interface ClaudeCodeAdapterOptions {
    /** Default: runs the program. A test gives its own. */
    runProgram?: ProgramRunner;
    /** Default: `HOME` of the environment a call is given. */
    home?: string;
    /** The environment `syncSkills`, which is given none, finds Claude Code's folder in. Default: this process's. */
    env?: NodeJS.ProcessEnv;
    /** Where `syncSkills` puts skills. Default: `skills` in Claude Code's folder. */
    skillsDir?: string;
    /** Whether setup also allows this plugin's gateway tools in Claude Code's permissions. Default false. */
    allowGatewayTools?: boolean;
    /** Optional outbound network hosts to add to `sandbox.network.allowedDomains` during setup. Default none. */
    allowedDomains?: readonly string[];
    /** Installed CLI's local marketplace. Source checkouts keep manual plugin registration. */
    pluginDir?: string;
    now?: () => Date;
}

export function createClaudeCodeAdapter(options: ClaudeCodeAdapterOptions = {}): AgentAdapter {
    const run = options.runProgram ?? runProgram;
    const home = (env: NodeJS.ProcessEnv): string => options.home ?? homeOf(env);
    const now = options.now ?? (() => new Date());
    return {
        name: AGENT_NAME,
        detect: (env) => detectClaudeCode(env, run, home(env)),
        doctor: (ctx) => doctor(ctx, { run, home: home(ctx.env) }),
        planSetup: (ctx) =>
            planSetup(ctx, {
                home: home(ctx.env),
                allowGatewayTools: options.allowGatewayTools === true,
                ...(options.pluginDir === undefined ? {} : { pluginDir: options.pluginDir }),
                ...(options.allowedDomains === undefined ? {} : { allowedDomains: options.allowedDomains }),
            }),
        applySetup: (changes) => applySetup(changes, now),
        removeSetup,
        async syncSkills(sources, overlays) {
            const env = options.env ?? process.env;
            const target = options.skillsDir ?? join(claudeConfigDir(env, home(env)), "skills");
            syncSkillsInto(target, sources, overlays);
        },
    };
}
