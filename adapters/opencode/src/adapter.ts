// Jig's adapter for OpenCode: the `AgentAdapter` contract of the protocol, put together from the parts.
import { join } from "node:path";
import type { AgentAdapter } from "@clawdbuilder/jig-protocol";
import { doctor } from "./doctor.ts";
import type { SandboxProber } from "./doctor.ts";
import { detectOpenCode, homeOf, OPENCODE_AGENT_NAME, runProgram } from "./install.ts";
import type { OpenCodeProgramRunner } from "./install.ts";
import { opencodeConfigDir } from "./paths.ts";
import { applySetup, planSetup, removeSetup } from "./setup.ts";
import { syncSkillsInto } from "./skills.ts";

/** Where the built bundles are: `dist/` of this package. */
const DIST = join(import.meta.dirname, "..", "dist");

export interface OpenCodeAdapterOptions {
    /** Default: runs the program. A test gives its own. */
    runProgram?: OpenCodeProgramRunner;
    /** Default: `HOME` of the environment a call is given. */
    home?: string;
    /** The environment `syncSkills`, which is given none, finds OpenCode's folder in. Default: this process's. */
    env?: NodeJS.ProcessEnv;
    /** Where `syncSkills` puts skills. Default: `skills` in OpenCode's config folder. */
    skillsDir?: string;
    /** Whether setup also allows the gateway's tools in OpenCode's permissions. Default false. */
    allowGatewayTools?: boolean;
    /** The Node program that runs the gateway. Default: the one running this. */
    nodePath?: string;
    /** The folder of the bundles (`jig-plugin.js`, `jig-gateway.mjs`, `jig-sandbox-shim.mjs`, `jig-sandbox-proxy.mjs`).
     *  Default: `dist/` of this package. */
    bundleDir?: string;
    now?: () => Date;
    /** Checks whether the OS sandbox works here, for doctor. Default: jig-sandbox's probe. A test gives its own. */
    probeSandbox?: SandboxProber;
}

export function createOpenCodeAdapter(options: OpenCodeAdapterOptions = {}): AgentAdapter {
    const run = options.runProgram ?? runProgram;
    const home = (env: NodeJS.ProcessEnv): string => options.home ?? homeOf(env);
    const now = options.now ?? (() => new Date());
    return {
        name: OPENCODE_AGENT_NAME,
        detect: (env) => detectOpenCode(env, run, home(env)),
        doctor: (ctx) =>
            doctor(ctx, {
                run,
                home: home(ctx.env),
                ...(options.probeSandbox === undefined ? {} : { probeSandbox: options.probeSandbox }),
            }),
        planSetup: (ctx) =>
            planSetup(ctx, {
                home: home(ctx.env),
                nodePath: options.nodePath ?? process.execPath,
                bundleDir: options.bundleDir ?? DIST,
                allowGatewayTools: options.allowGatewayTools === true,
            }),
        applySetup: (changes) => applySetup(changes, now),
        removeSetup,
        async syncSkills(sources, overlays) {
            const env = options.env ?? process.env;
            const target = options.skillsDir ?? join(opencodeConfigDir(env, home(env)), "skills");
            syncSkillsInto(target, sources, overlays);
        },
    };
}
