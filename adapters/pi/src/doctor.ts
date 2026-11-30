// What is wrong with Jig's setup in Pi, and what to do about each thing. It reads and changes nothing.
import { join } from "node:path";
import { configFile, describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentDoctorContext, DoctorLine } from "@clawdbuilder/jig-protocol";
import { readTextIfAny } from "./files.ts";
import { findPi, meetsMinimum, MINIMUM_PI } from "./install.ts";
import type { PiFinding, PiProgramRunner } from "./install.ts";
import { legacyJigConfigPaths } from "./paths.ts";
import { listedJigSource } from "./settings.ts";
import type { PiLocation } from "./settings.ts";

const SETUP = "Run `jig setup pi`";

/** The labels and the wording of the CLI for the same facts, so that each is said once. */
function configLines(jig: LoadedPolicyConfig): DoctorLine[] {
    const label = "Jig configuration";
    if (jig.problems.length > 0) {
        return jig.problems.map((problem) => ({
            status: "error",
            label,
            detail: describeProblem(problem),
            fix: `Fix ${problem.source}. Until then only reads go on`,
        }));
    }
    if (!jig.exists) {
        const detail = `there is no ${jig.configFile}, so the defaults apply`;
        return [{ status: "warn", label, detail, fix: SETUP }];
    }
    const extended = jig.files.length > 1 ? ` and ${jig.files.length - 1} extended file(s)` : "";
    return [{ status: "ok", label, detail: `${jig.configFile}${extended}` }];
}

/**
 * Settings an older Jig keeps elsewhere. Jig's Pi plugins still read the `jig.json` in the agent folder of the session,
 * so the hint is to copy what should be shared, never to move the file away.
 */
function legacyLines(ctx: AgentDoctorContext, jig: LoadedPolicyConfig, { piDir, home }: PiLocation): DoctorLine[] {
    return legacyJigConfigPaths(ctx.env, home, piDir, jig.configFile).map((file) => ({
        status: jig.exists ? "info" : "warn",
        label: "Legacy jig.json",
        detail: `${file} is not read here: this check reads ${jig.configFile}. Jig's Pi plugins still read it in their agent folder`,
        fix: `Copy what every agent should follow into ${jig.configFile} or a file it extends, and keep ${file} for Pi`,
    }));
}

function installLine({ program, folder, version, configDir }: PiFinding): DoctorLine {
    const label = "Pi";
    if (!program && !folder) {
        return { status: "error", label, detail: "not found on this machine", fix: "Install Pi" };
    }
    const check = `Check that \`pi --version\` shows ${MINIMUM_PI} or newer`;
    if (!program) {
        const detail = `${configDir} is there, but the pi program did not answer`;
        return { status: "warn", label, detail, fix: check };
    }
    if (version === undefined) {
        return { status: "warn", label, detail: "its version could not be read", fix: check };
    }
    if (!meetsMinimum(version, MINIMUM_PI)) {
        const detail = `${version} is older than ${MINIMUM_PI}, the oldest Pi that Jig runs with`;
        return { status: "error", label, detail, fix: "Update Pi with `pi update`" };
    }
    return { status: "ok", label, detail: version };
}

function settingsLine(location: PiLocation, packageSpec: string): DoctorLine {
    const label = "Pi settings";
    const file = join(location.piDir, "settings.json");
    try {
        const source = listedJigSource(readTextIfAny(file), location);
        if (source !== undefined) return { status: "ok", label, detail: `${file} lists Jig as ${source}` };
        const fix = `${SETUP} or \`pi install ${packageSpec}\``;
        return { status: "warn", label, detail: `@clawdbuilder/jig is not among the packages in ${file}`, fix };
    } catch (error) {
        const detail = `${file}: ${error instanceof Error ? error.message : String(error)}`;
        const fix = "Repair the file so that it holds one JSON object, with `packages` as a list";
        return { status: "error", label, detail, fix };
    }
}

export async function doctor(
    ctx: AgentDoctorContext,
    options: { run: PiProgramRunner; home: string; packageSpec: string },
): Promise<DoctorLine[]> {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const found = await findPi(ctx.env, options.run, options.home);
    const location: PiLocation = { piDir: found.configDir, home: options.home };
    return [
        ...configLines(jig),
        ...legacyLines(ctx, jig, location),
        installLine(found),
        settingsLine(location, options.packageSpec),
    ];
}
