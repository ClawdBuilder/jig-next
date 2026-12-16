// The systemd --user unit and launchd plist of the Jig daemon, rendered, read back and checked without starting
// anything. Only `node:fs` and `node:path`: light commands load this file. Both managers read them as code at login.
import {
    closeSync,
    constants,
    fstatSync,
    lstatSync,
    openSync,
    readdirSync,
    readSync,
    readlinkSync,
    statSync,
} from "node:fs";
import path from "node:path";

export type ServicePlatform = "linux" | "darwin";
export type ServiceManager = "systemd" | "launchd";
export const SYSTEMD_UNIT = "jig-daemon.service";
export const LAUNCHD_LABEL = "io.github.clawdbuilder.jig-daemon";
export const LAUNCHD_PLIST = `${LAUNCHD_LABEL}.plist`;
export const SERVICE_MARKER = "Managed by Jig (jig daemon install), format 1";
export const SERVICE_JSON_PREFIX = "jig-service: ";
export const SERVICE_LOG_NAME = "service.log";
const MAX_SERVICE_FILE_BYTES = 128 * 1024;
const MAX_VALUE_LENGTH = 4096;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/u;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ServiceMetadata {
    node: string;
    entry: string;
    configDir: string;
    stateDir: string;
    port: number | null;
}
export interface ServiceSpec {
    node: string;
    entry: string;
    configDir: string;
    stateDir: string;
    port?: number | null;
    env?: Readonly<Record<string, string>>;
}
export interface ServiceLayout {
    manager: ServiceManager;
    label: string;
    file: string;
    directory: string;
    wantsFile?: string;
    dropInDirs: string[];
}
export type ServiceFileInspection =
    | { status: "absent"; file: string }
    | { status: "not-regular"; file: string; reason: string; linkTarget?: string }
    | { status: "foreign"; file: string; text: string }
    | { status: "marked"; file: string; text: string; metadata?: ServiceMetadata };

export function supportedServicePlatform(platform: NodeJS.Platform): platform is ServicePlatform {
    return platform === "linux" || platform === "darwin";
}

export function serviceLayout(options: {
    platform: NodeJS.Platform;
    home: string;
    env?: NodeJS.ProcessEnv;
}): ServiceLayout {
    if (options.platform === "darwin") {
        const directory = path.join(options.home, "Library", "LaunchAgents");
        const file = path.join(directory, LAUNCHD_PLIST);
        return { manager: "launchd", label: LAUNCHD_LABEL, file, directory, dropInDirs: [] };
    }
    if (options.platform !== "linux") throw new Error(`no service manager is supported on ${options.platform}`);
    const xdg = options.env?.XDG_CONFIG_HOME;
    const configHome = xdg !== undefined && path.isAbsolute(xdg) ? xdg : path.join(options.home, ".config");
    const directory = path.join(configHome, "systemd", "user");
    const file = path.join(directory, SYSTEMD_UNIT);
    const userControl = path.join(configHome, "systemd", "user.control");
    const dropInDirs = [
        path.join(directory, `${SYSTEMD_UNIT}.d`),
        path.join(userControl, `${SYSTEMD_UNIT}.d`),
        `/run/systemd/user.control/${SYSTEMD_UNIT}.d`,
        `/run/systemd/user/${SYSTEMD_UNIT}.d`,
        `/etc/systemd/user.control/${SYSTEMD_UNIT}.d`,
        `/etc/systemd/user/${SYSTEMD_UNIT}.d`,
        `/usr/local/lib/systemd/user/${SYSTEMD_UNIT}.d`,
        `/usr/lib/systemd/user/${SYSTEMD_UNIT}.d`,
    ];
    const wantsFile = path.join(directory, "default.target.wants", SYSTEMD_UNIT);
    const manager: ServiceManager = "systemd";
    const label = SYSTEMD_UNIT;
    return { manager, label, file, directory, wantsFile, dropInDirs: [...new Set(dropInDirs)] };
}

function plain(value: unknown, what: string, absolute = false): string {
    if (typeof value !== "string" || value === "" || value.length > MAX_VALUE_LENGTH || CONTROL_CHARS.test(value)) {
        throw new Error(`${what} must be one line of 1 to ${MAX_VALUE_LENGTH} characters with no control characters`);
    }
    if (absolute && !path.isAbsolute(value)) throw new Error(`${what} must be an absolute path`);
    return value;
}

function metadataOf(spec: ServiceSpec): ServiceMetadata {
    const port = spec.port ?? null;
    if (port !== null && (!Number.isSafeInteger(port) || port < 0 || port > 65_535)) {
        throw new Error("the service port must be a whole number from 0 to 65535");
    }
    const node = plain(spec.node, "the service's node", true);
    if (/^[@+\-!:]/.test(node)) throw new Error("the service's node path may not start with @, -, +, ! or :");
    const entry = plain(spec.entry, "the service's jig entry", true);
    const configDir = plain(spec.configDir, "the service's config folder", true);
    const stateDir = plain(spec.stateDir, "the service's state folder", true);
    return { node, entry, configDir, stateDir, port };
}

function envEntries(env: Readonly<Record<string, string>> | undefined): Array<[string, string]> {
    const entries = Object.entries(env ?? {});
    for (const [name, value] of entries) {
        if (!ENV_NAME.test(name)) throw new Error(`the service environment name "${name}" is not valid`);
        plain(value, `the service environment value of ${name}`);
    }
    return entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** One `ExecStart=` argument: quoted, `%` and `$` doubled and `\` and `"` escaped. */
export function systemdExecArgument(value: string): string {
    plain(value, "an ExecStart argument");
    let out = "";
    for (const ch of value) {
        if (ch === "\\" || ch === '"') out += `\\${ch}`;
        else if (ch === "%") out += "%%";
        else if (ch === "$") out += "$$";
        else out += ch;
    }
    return `"${out}"`;
}

/** One `Environment=` entry: quoted whole, `$` left for the environment itself. */
export function systemdEnvironmentEntry(name: string, value: string): string {
    if (!ENV_NAME.test(name)) throw new Error(`the service environment name "${name}" is not valid`);
    plain(value, `the service environment value of ${name}`);
    let out = "";
    for (const ch of value) {
        if (ch === "\\" || ch === '"') out += `\\${ch}`;
        else if (ch === "%") out += "%%";
        else out += ch;
    }
    return `"${name}=${out}"`;
}

/** `WorkingDirectory=`: unquoted, `%` doubled, `\` and `$` literal. */
export function systemdWorkingDirectory(dir: string): string {
    plain(dir, "the service's working folder", true);
    return dir.replaceAll("%", "%%");
}

/** Text in an XML element or attribute: entities escaped, every control character refused. */
export function xmlEscape(value: string): string {
    if (typeof value !== "string" || value.length > MAX_VALUE_LENGTH || CONTROL_CHARS.test(value)) {
        throw new Error("an XML value must be one line with no control characters");
    }
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}

function serviceArgs(metadata: ServiceMetadata): string[] {
    const args = [metadata.node, metadata.entry, "serve", "--service", "--config-dir", metadata.configDir];
    if (metadata.port !== null) args.push("--port", String(metadata.port));
    return args;
}

export function renderSystemdUnit(spec: ServiceSpec): string {
    const metadata = metadataOf(spec);
    const env = envEntries(spec.env);
    const exec = serviceArgs(metadata).map(systemdExecArgument).join(" ");
    return [
        `# ${SERVICE_MARKER}`,
        `# ${SERVICE_JSON_PREFIX}${JSON.stringify(metadata)}`,
        "[Unit]",
        "Description=Jig daemon",
        "StartLimitIntervalSec=300",
        "StartLimitBurst=5",
        "",
        "[Service]",
        "Type=exec",
        `ExecStart=${exec}`,
        `WorkingDirectory=${systemdWorkingDirectory(path.join(metadata.stateDir, "daemon"))}`,
        ...env.map(([name, value]) => `Environment=${systemdEnvironmentEntry(name, value)}`),
        "UnsetEnvironment=NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT BROWSER",
        "UMask=0077",
        "KillMode=process",
        "OOMPolicy=continue",
        "Restart=on-failure",
        "RestartSec=5",
        "RestartPreventExitStatus=78",
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
    ].join("\n");
}

function plistMetadataComment(metadata: ServiceMetadata): string {
    // An XML comment may not hold `--`, so every hyphen of the JSON is written as an escape.
    const json = JSON.stringify(metadata).replaceAll("-", "\\u002d");
    return `<!-- ${SERVICE_JSON_PREFIX}${json} -->`;
}

export function renderLaunchdPlist(spec: ServiceSpec): string {
    const metadata = metadataOf(spec);
    const env = new Map<string, string>(envEntries(spec.env));
    for (const name of ["NODE_OPTIONS", "NODE_PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH"]) env.set(name, "");
    const envKeys = [...env.keys()].sort();
    const log = path.join(metadata.stateDir, "daemon", SERVICE_LOG_NAME);
    const args = serviceArgs(metadata).map((arg) => `        <string>${xmlEscape(arg)}</string>`);
    const envLines = envKeys.flatMap((name) => [
        `        <key>${xmlEscape(name)}</key>`,
        `        <string>${xmlEscape(env.get(name) ?? "")}</string>`,
    ]);
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<!-- ${SERVICE_MARKER} -->`,
        plistMetadataComment(metadata),
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        "<dict>",
        "    <key>Label</key>",
        `    <string>${xmlEscape(LAUNCHD_LABEL)}</string>`,
        "    <key>ProgramArguments</key>",
        "    <array>",
        ...args,
        "    </array>",
        "    <key>WorkingDirectory</key>",
        `    <string>${xmlEscape(path.join(metadata.stateDir, "daemon"))}</string>`,
        "    <key>EnvironmentVariables</key>",
        "    <dict>",
        ...envLines,
        "    </dict>",
        "    <key>RunAtLoad</key>",
        "    <true/>",
        "    <key>KeepAlive</key>",
        "    <dict>",
        "        <key>SuccessfulExit</key>",
        "        <false/>",
        "    </dict>",
        "    <key>AbandonProcessGroup</key>",
        "    <true/>",
        "    <key>Umask</key>",
        "    <integer>63</integer>",
        "    <key>StandardOutPath</key>",
        `    <string>${xmlEscape(log)}</string>`,
        "    <key>StandardErrorPath</key>",
        `    <string>${xmlEscape(log)}</string>`,
        "</dict>",
        "</plist>",
        "",
    ].join("\n");
}

export function renderServiceFile(platform: ServicePlatform, spec: ServiceSpec): string {
    return platform === "darwin" ? renderLaunchdPlist(spec) : renderSystemdUnit(spec);
}

function hasMarker(text: string): boolean {
    return text.split("\n").some((line) => {
        const trimmed = line.trim();
        return trimmed === `# ${SERVICE_MARKER}` || trimmed === `<!-- ${SERVICE_MARKER} -->`;
    });
}

function metadataFromText(text: string): ServiceMetadata | undefined {
    for (const line of text.split("\n")) {
        const trimmed = line.trim();
        let json: string | undefined;
        if (trimmed.startsWith(`# ${SERVICE_JSON_PREFIX}`)) json = trimmed.slice(`# ${SERVICE_JSON_PREFIX}`.length);
        else if (trimmed.startsWith(`<!-- ${SERVICE_JSON_PREFIX}`) && trimmed.endsWith(" -->")) {
            json = trimmed.slice(`<!-- ${SERVICE_JSON_PREFIX}`.length, -4);
        }
        if (json === undefined) continue;
        try {
            const value = JSON.parse(json) as Partial<ServiceMetadata> | null;
            if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
            const { node, entry, configDir, stateDir, port } = value;
            const validPort =
                port === null ||
                (typeof port === "number" && Number.isSafeInteger(port) && port >= 0 && port <= 65_535);
            if (!validPort) return undefined;
            plain(node, "node", true);
            plain(entry, "entry", true);
            plain(configDir, "configDir", true);
            plain(stateDir, "stateDir", true);
            return {
                node: node as string,
                entry: entry as string,
                configDir: configDir as string,
                stateDir: stateDir as string,
                port: port as number | null,
            };
        } catch {
            return undefined;
        }
    }
    return undefined;
}

export function parseServiceMetadata(text: string): ServiceMetadata | undefined {
    return hasMarker(text) ? metadataFromText(text) : undefined;
}

export function inspectServiceFile(file: string): ServiceFileInspection {
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent", file };
        throw error;
    }
    if (stat.isSymbolicLink()) {
        let linkTarget: string | undefined;
        try {
            linkTarget = readlinkSync(file);
        } catch {
            // A link gone in the meantime.
        }
        const masked = linkTarget === "/dev/null";
        const reason = masked ? "it is a masked unit (a symbolic link to /dev/null)" : "it is a symbolic link";
        return { status: "not-regular", file, reason, ...(linkTarget === undefined ? {} : { linkTarget }) };
    }
    if (!stat.isFile()) return { status: "not-regular", file, reason: "it is not a regular file" };
    if (stat.size > MAX_SERVICE_FILE_BYTES) {
        return { status: "not-regular", file, reason: `it is larger than ${MAX_SERVICE_FILE_BYTES} bytes` };
    }
    let fd: number;
    try {
        fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
        return { status: "not-regular", file, reason: `it cannot be read: ${(error as Error).message}` };
    }
    try {
        const fstat = fstatSync(fd);
        if (!fstat.isFile() || fstat.size > MAX_SERVICE_FILE_BYTES) {
            return { status: "not-regular", file, reason: "it is not a plain file or is too large" };
        }
        const buffer = Buffer.alloc(fstat.size);
        let length = 0;
        while (length < buffer.length) {
            const read = readSync(fd, buffer, length, buffer.length - length, null);
            if (read === 0) break;
            length += read;
        }
        const text = buffer.subarray(0, length).toString("utf8");
        if (!hasMarker(text)) return { status: "foreign", file, text };
        const metadata = metadataFromText(text);
        return { status: "marked", file, text, ...(metadata === undefined ? {} : { metadata }) };
    } finally {
        closeSync(fd);
    }
}

/** Drop-in folders of the systemd unit that exist (even empty): `doctor` warns about them. */
export function existingDropInDirs(layout: ServiceLayout): string[] {
    return layout.dropInDirs.filter((dir) => {
        try {
            return statSync(dir).isDirectory();
        } catch {
            return false;
        }
    });
}

/** `.conf` drop-ins that exist in the unit's folders: `install` refuses to write over a unit they may change. */
export function existingDropInFiles(layout: ServiceLayout): string[] {
    const files: string[] = [];
    for (const dir of layout.dropInDirs) {
        try {
            for (const name of readdirSync(dir)) if (name.endsWith(".conf")) files.push(path.join(dir, name));
        } catch {
            // Missing or unreadable: no drop-in there.
        }
    }
    return files.sort();
}

type PathProbe = (entry: string) => { exists: boolean; directory: boolean; worldWritable: boolean };

export interface ServicePathFilter {
    cwd: string;
    home: string;
    tmpDir?: string;
    probe?: PathProbe;
}
export interface DroppedPathEntry {
    entry: string;
    reason: string;
}
function inside(child: string, folder: string): boolean {
    const relative = path.relative(folder, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function defaultPathProbe(entry: string): ReturnType<PathProbe> {
    try {
        const stat = statSync(entry);
        return { exists: true, directory: stat.isDirectory(), worldWritable: (stat.mode & 0o002) !== 0 };
    } catch {
        return { exists: false, directory: false, worldWritable: false };
    }
}

function pathEntryProblem(
    entry: string,
    resolved: string,
    roots: ReadonlySet<string>,
    options: ServicePathFilter,
    probe: NonNullable<ServicePathFilter["probe"]>,
): string | undefined {
    if (!path.isAbsolute(entry)) return "not absolute";
    const root = [...roots].find((one) => inside(resolved, one));
    if (root !== undefined) return `inside ${root}`;
    const excludeCwd = !inside(options.home, options.cwd) && path.isAbsolute(options.cwd);
    if (excludeCwd && inside(resolved, options.cwd)) return "inside the folder jig was run from";
    const checked = probe(resolved);
    if (!checked.exists) return "does not exist";
    if (!checked.directory) return "not a folder";
    if (checked.worldWritable) return "world-writable";
    return undefined;
}

/** The durable `PATH` of the service: no relative, missing, world-writable or temporary entry, and no entry inside the
 *  project folder install was run from (never home or an ancestor of home). */
export type FilteredPath = { path: string; dropped: DroppedPathEntry[] };

export function filterServicePath(value: string | undefined, options: ServicePathFilter): FilteredPath {
    const probe = options.probe ?? defaultPathProbe;
    const roots = new Set(["/tmp", "/var/tmp", "/run"]);
    if (options.tmpDir !== undefined && path.isAbsolute(options.tmpDir)) roots.add(path.resolve(options.tmpDir));
    const seenRaw = new Set<string>();
    const seenResolved = new Set<string>();
    const kept: string[] = [];
    const dropped: DroppedPathEntry[] = [];
    for (const entry of (value ?? "").split(path.delimiter)) {
        if (entry === "" || seenRaw.has(entry)) continue;
        seenRaw.add(entry);
        const resolved = path.resolve(entry);
        const reason = pathEntryProblem(entry, resolved, roots, options, probe);
        if (reason !== undefined) {
            dropped.push({ entry, reason });
            continue;
        }
        if (seenResolved.has(resolved)) continue;
        seenResolved.add(resolved);
        kept.push(resolved);
    }
    return { path: kept.join(path.delimiter), dropped };
}

export interface ServiceEnvironmentOptions {
    platform: ServicePlatform;
    env: NodeJS.ProcessEnv;
    home: string;
    cwd: string;
    configDir: string;
    stateDir: string;
    probe?: ServicePathFilter["probe"];
}
export interface ServiceEnvironment {
    env: Record<string, string>;
    droppedPath: DroppedPathEntry[];
    warnings: string[];
}
/** The allow-list of variables written into the unit: durable locations only, never a session's screen or token. */
export function serviceEnvironment(options: ServiceEnvironmentOptions): ServiceEnvironment {
    const { env } = options;
    const out: Record<string, string> = {};
    const warnings: string[] = [];
    const filtered = filterServicePath(env.PATH, {
        cwd: options.cwd,
        home: options.home,
        ...(env.TMPDIR === undefined ? {} : { tmpDir: env.TMPDIR }),
        ...(options.probe === undefined ? {} : { probe: options.probe }),
    });
    if (filtered.path !== "") out.PATH = filtered.path;
    out.JIG_CONFIG_DIR = options.configDir;
    out.JIG_STATE_DIR = options.stateDir;
    for (const [name, value] of Object.entries(env)) {
        if (CONTROL_CHARS.test(value ?? ""))
            warnings.push(`${name} has control characters and was left out of the service environment`);
        if (typeof value !== "string" || value === "" || value.length > MAX_VALUE_LENGTH || CONTROL_CHARS.test(value))
            continue;
        if (name === "PASSWORD_STORE_DIR" || name === "GNUPGHOME") out[name] = value;
        else if (/^XDG_(?:CONFIG|DATA|STATE|CACHE)_HOME$/.test(name) && path.isAbsolute(value)) out[name] = value;
        else if (options.platform === "darwin" && (name === "LANG" || /^LC_[A-Z_]{1,32}$/.test(name)))
            out[name] = value;
    }
    return { env: out, droppedPath: filtered.dropped, warnings };
}
