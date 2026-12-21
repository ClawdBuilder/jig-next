// What is wrong with Jig's setup in Pi, and what to do about each thing. It reads and changes nothing.
import { isAbsolute, join } from "node:path";
import { configFile, configuredAgentConfigDir, describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentDoctorContext, DoctorLine } from "@clawdbuilder/jig-protocol";
import { effectiveNetworkMode, probeSandbox } from "@clawdbuilder/jig-sandbox/pure";
import type { ProbeOptions, SandboxProbe } from "@clawdbuilder/jig-sandbox/pure";
import { readTextIfAny } from "./files.ts";
import { findPi, meetsMinimum, MINIMUM_PI } from "./install.ts";
import type { PiFinding, PiProgramRunner } from "./install.ts";
import { legacyJigConfigPaths } from "./paths.ts";
import {
    isJigLastInPackages,
    JIG_PI_PACKAGE,
    LEGACY_JIG_PACKAGE,
    listedJigSource,
    listedLegacyJigSource,
} from "./settings.ts";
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
 * Settings an older Jig keeps elsewhere. The older Pi package still reads the `jig.json` in the agent folder of the
 * session, so while it is in use the hint is to copy what should be shared, never to move the file away. Jig for Pi reads
 * the canonical file only, so with it the older file is not read at all.
 */
function legacyLines(
    ctx: AgentDoctorContext,
    jig: LoadedPolicyConfig,
    { piDir, home }: PiLocation,
    jigPiListed: boolean,
): DoctorLine[] {
    return legacyJigConfigPaths(ctx.env, home, piDir, jig.configFile).map((file) => ({
        status: jig.exists ? "info" : "warn",
        label: "Legacy jig.json",
        ...(jigPiListed
            ? {
                  detail: `${file} is a Jig v1 file that nothing reads now: ${JIG_PI_PACKAGE} reads ${jig.configFile}`,
                  fix: `Move what you still want from ${file} into ${jig.configFile} or a file it extends`,
              }
            : {
                  detail: `${file} is not read here: this check reads ${jig.configFile}. Jig's Pi plugins still read it in their agent folder`,
                  fix: `Copy what every agent should follow into ${jig.configFile} or a file it extends, and keep ${file} for Pi`,
              }),
    }));
}

/** `$JIG_HOME` was the home of Jig v1. Jig still reads `jig.json` there when `$JIG_CONFIG_DIR` is not set. */
function jigHomeLines(env: NodeJS.ProcessEnv): DoctorLine[] {
    const named = env.JIG_HOME?.trim();
    if (named === undefined || named === "") return [];
    return [
        {
            status: "warn",
            label: "$JIG_HOME",
            detail: `JIG_HOME is set (${named}): without JIG_CONFIG_DIR, Jig reads jig.json there instead of ~/.config/jig`,
            fix: "Unset JIG_HOME, or set JIG_CONFIG_DIR to the folder you mean",
        },
    ];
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

/** The version an npm source names (`npm:@clawdbuilder/jig-pi@0.2.0` names 0.2.0), null when it names none, and undefined
 *  for a source that is not Jig for Pi from npm (a path or a git repository, whose version is the person's business). */
export function npmVersionOf(source: string): string | null | undefined {
    const spec = source.trim();
    const prefix = `npm:${JIG_PI_PACKAGE}`;
    if (spec === prefix) return null;
    return spec.startsWith(`${prefix}@`) ? spec.slice(prefix.length + 1) : undefined;
}

/**
 * Whether the Jig for Pi that Pi installs is the one this Jig sets up (`packageSpec` names the version when the CLI made
 * the adapter): the extension and the CLI read the same files and are released together, so one of another version, or
 * one with no version (Pi then installs whatever is newest), is a warning. Nothing to say when either names no version.
 */
function versionLine(source: string, packageSpec: string, file: string): DoctorLine | undefined {
    if (isAbsolute(packageSpec) && source !== packageSpec) {
        return {
            status: "warn",
            label: "Pi package source",
            detail: `${file} lists a different Jig extension from this installation`,
            fix: "Review the existing Jig entry. To switch, remove it from Pi's packages and run `jig setup pi`.",
        };
    }
    const wanted = npmVersionOf(packageSpec);
    const listed = npmVersionOf(source);
    if (typeof wanted !== "string" || listed === undefined || listed === wanted) return undefined;
    const detail =
        listed === null
            ? `${file} lists ${source} with no version, so Pi installs whatever is newest; this Jig is ${wanted}`
            : `${file} lists Jig for Pi ${listed}; this Jig is ${wanted}`;
    const fix = `Run \`pi install ${packageSpec}\`, then remove ${source} from packages in ${file}`;
    return { status: "warn", label: "Pi package version", detail, fix };
}

/** What Pi's packages say about Jig: whether Jig for Pi is listed, beside the older package or not, and last. */
function settingsLines(location: PiLocation, packageSpec: string): { lines: DoctorLine[]; jigPiListed: boolean } {
    const label = "Pi settings";
    const file = join(location.piDir, "settings.json");
    let text: string | undefined;
    let source: string | undefined;
    let legacy: string | undefined;
    try {
        text = readTextIfAny(file);
        source = listedJigSource(text, location);
        legacy = listedLegacyJigSource(text, location);
    } catch (error) {
        const detail = `${file}: ${error instanceof Error ? error.message : String(error)}`;
        const fix = "Repair the file so that it holds one JSON object, with `packages` as a list";
        return { lines: [{ status: "error", label, detail, fix }], jigPiListed: false };
    }
    const takeOut = `Remove ${legacy} from packages in ${file}`;
    if (source === undefined) {
        const install = isAbsolute(packageSpec) ? SETUP : `${SETUP} or \`pi install ${packageSpec}\``;
        if (legacy !== undefined) {
            const detail = `${file} lists the older Jig v1 package (${legacy}), not ${JIG_PI_PACKAGE}`;
            return {
                lines: [
                    {
                        status: "warn",
                        label,
                        detail,
                        fix: isAbsolute(packageSpec)
                            ? `${takeOut}, then run \`jig setup pi\``
                            : `${install}, then remove ${legacy} from packages in ${file}`,
                    },
                ],
                jigPiListed: false,
            };
        }
        const detail = `${JIG_PI_PACKAGE} is not among the packages in ${file}`;
        return { lines: [{ status: "warn", label, detail, fix: install }], jigPiListed: false };
    }
    if (legacy !== undefined) {
        const detail = `${file} lists both ${source} and the older ${LEGACY_JIG_PACKAGE} (${legacy}): their tools collide`;
        return { lines: [{ status: "error", label, detail, fix: takeOut }], jigPiListed: true };
    }
    const lines: DoctorLine[] = [{ status: "ok", label, detail: `${file} lists Jig as ${source}` }];
    const version = versionLine(source, packageSpec, file);
    if (version !== undefined) lines.push(version);
    if (!isJigLastInPackages(text, location)) {
        lines.push({
            status: "warn",
            label: "Pi package order",
            detail: `${source} is not the last of Pi's packages: an extension after it can change a tool call's arguments after Jig judged them`,
            fix: `Move ${source} to the end of packages in ${file}`,
        });
    }
    return { lines, jigPiListed: true };
}

/** Checks whether the OS sandbox works here. A test gives its own. */
export type SandboxProber = (options: ProbeOptions) => Promise<SandboxProbe>;

const UNSANDBOXED_BANG = "commands typed with ! (user_bash) run outside it";

/** Whether Jig's `bash` in Pi runs in the OS sandbox here: it does when the probe works, it refuses every command when
 *  the sandbox is on and cannot start, and it runs unsandboxed only when the person switched the sandbox off. */
export async function sandboxLines(
    found: PiFinding,
    jig: LoadedPolicyConfig,
    env: NodeJS.ProcessEnv,
    home: string,
    probe: SandboxProber,
): Promise<DoctorLine[]> {
    if (!found.program && !found.folder) return [];
    const label = "Pi OS sandbox";
    if (!jig.sandbox.enabled) {
        return [
            {
                status: "warn",
                label,
                detail: "sandbox.enabled is false in jig.json: Pi's bash runs without an OS sandbox and can reach user-owned files",
                fix: 'Remove "enabled": false from sandbox in jig.json once bubblewrap (Linux) or sandbox-exec (macOS) is there',
            },
        ];
    }
    const result = await probe({ env, home, programs: jig.sandbox.programs });
    const mode = effectiveNetworkMode(jig.sandbox.network.mode);
    if (result.ok) {
        const version = result.version === undefined ? "" : ` ${result.version}`;
        const detail = `${result.backend}${version}, network ${mode}; ${UNSANDBOXED_BANG}`;
        return [{ status: "ok", label, detail }];
    }
    if (result.backend === "none" && process.platform !== "linux" && process.platform !== "darwin") {
        return [
            {
                status: "warn",
                label,
                detail: result.reason ?? "no OS sandbox on this platform",
                fix: result.fix ?? 'Set "sandbox": { "enabled": false } in jig.json to let bash run without one',
            },
        ];
    }
    const wsl = result.wsl === true && result.wslInteropBlocked === false ? " (WSL interop reached Windows)" : "";
    return [
        {
            status: "error",
            label,
            detail: `${result.reason ?? "the OS sandbox does not start"}${wsl}: Jig's bash refuses every command`,
            fix:
                result.fix ??
                'Install bubblewrap (sudo apt install bubblewrap), or set "sandbox": { "enabled": false } in jig.json',
        },
    ];
}

export async function doctor(
    ctx: AgentDoctorContext,
    options: { run: PiProgramRunner; home: string; packageSpec: string; probeSandbox?: SandboxProber },
): Promise<DoctorLine[]> {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const profileDir = configuredAgentConfigDir(jig, "pi", options.home);
    const found = await findPi(ctx.env, options.run, options.home, profileDir);
    const location: PiLocation = { piDir: found.configDir, home: options.home };
    const settings = settingsLines(location, options.packageSpec);
    return [
        ...configLines(jig),
        ...legacyLines(ctx, jig, location, settings.jigPiListed),
        ...jigHomeLines(ctx.env),
        installLine(found),
        ...(await sandboxLines(found, jig, ctx.env, options.home, options.probeSandbox ?? probeSandbox)),
        ...settings.lines,
    ];
}
