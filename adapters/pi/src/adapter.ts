// Jig's adapter for Pi: the `AgentAdapter` contract of the protocol, put together from the parts.
import { join } from "node:path";
import type { AgentAdapter } from "@clawdbuilder/jig-protocol";
import { doctor } from "./doctor.ts";
import type { SandboxProber } from "./doctor.ts";
import { detectPi, homeOf, PI_AGENT_NAME, runProgram } from "./install.ts";
import type { PiProgramRunner } from "./install.ts";
import { piAgentDir } from "./paths.ts";
import { PI_PACKAGE_SPEC } from "./settings.ts";
import { applySetup, planSetup, removeSetup } from "./setup.ts";
import { syncSkillsInto } from "./skills.ts";

export interface PiAdapterOptions {
    /** Default: runs the program. A test gives its own. */
    runProgram?: PiProgramRunner;
    /** Default: `HOME` of the environment a call is given. */
    home?: string;
    /** The environment `syncSkills`, which is given none, finds Pi's folder in. Default: this process's. */
    env?: NodeJS.ProcessEnv;
    /** Where `syncSkills` puts skills. Default: `skills` in Pi's agent folder. */
    skillsDir?: string;
    /** What setup adds to Pi's packages when Jig is not among them. Default: `PI_PACKAGE_SPEC`. */
    packageSpec?: string;
    now?: () => Date;
    /** Checks whether the OS sandbox works here, for doctor. Default: jig-sandbox's probe. A test gives its own. */
    probeSandbox?: SandboxProber;
}

export function createPiAdapter(options: PiAdapterOptions = {}): AgentAdapter {
    const run = options.runProgram ?? runProgram;
    const home = (env: NodeJS.ProcessEnv): string => options.home ?? homeOf(env);
    const now = options.now ?? (() => new Date());
    const packageSpec = options.packageSpec ?? PI_PACKAGE_SPEC;
    return {
        name: PI_AGENT_NAME,
        detect: (env) => detectPi(env, run, home(env)),
        doctor: (ctx) =>
            doctor(ctx, {
                run,
                home: home(ctx.env),
                packageSpec,
                ...(options.probeSandbox === undefined ? {} : { probeSandbox: options.probeSandbox }),
            }),
        planSetup: (ctx) => planSetup(ctx, { home: home(ctx.env), packageSpec }),
        applySetup: (changes) => applySetup(changes, now),
        removeSetup,
        async syncSkills(sources, overlays) {
            const env = options.env ?? process.env;
            const target = options.skillsDir ?? join(piAgentDir(env, home(env)), "skills");
            syncSkillsInto(target, sources, overlays);
        },
    };
}
