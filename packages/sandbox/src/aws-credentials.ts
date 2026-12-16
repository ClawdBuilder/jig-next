// Zero-dependency host-only AWS credential resolver: environment first, then shared credentials/config INI profiles,
// then an explicitly opted-in `credential_process`. Secrets never appear in error messages.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface AwsCredentials {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly sessionToken?: string;
}

export interface HostAwsCredentials extends AwsCredentials {
    readonly region?: string;
    readonly expiration?: string;
}

export interface HostAwsCredentialsOptions {
    readonly env?: NodeJS.ProcessEnv;
    readonly home?: string;
    /** Explicit profile name; otherwise AWS_PROFILE, AWS_DEFAULT_PROFILE, then `default`. */
    readonly profile?: string;
    /** Opt in to running a profile's `credential_process` command on the host. Default false. */
    readonly allowCredentialProcess?: boolean;
}

type IniProfiles = Record<string, Record<string, string>>;

function nonEmpty(value: string | undefined): string | undefined {
    if (value === undefined) return undefined;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
}

function expandHome(file: string, home: string): string {
    if (file === "~") return home;
    if (file.startsWith("~/")) return path.join(home, file.slice(2));
    return file;
}

function parseIni(text: string, kind: "config" | "credentials"): IniProfiles {
    const profiles: IniProfiles = {};
    let current: Record<string, string> | undefined;
    for (const rawLine of text.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
        if (trimmed.startsWith("[")) {
            if (!trimmed.endsWith("]")) {
                current = undefined;
                continue;
            }
            let section = trimmed.slice(1, -1).trim();
            if (kind === "config" && section.startsWith("profile ")) {
                section = section.slice("profile ".length).trim();
            }
            current = profiles[section] ?? {};
            profiles[section] = current;
            continue;
        }
        if (current === undefined) continue;
        const eq = rawLine.indexOf("=");
        if (eq < 0) continue;
        const key = rawLine.slice(0, eq).trim().toLowerCase();
        if (key === "") continue;
        current[key] = rawLine.slice(eq + 1).trim();
    }
    return profiles;
}

function readIniFile(file: string, kind: "config" | "credentials"): IniProfiles | undefined {
    let text: string;
    try {
        text = readFileSync(file, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw new Error(`could not read AWS ${kind} file ${file}`);
    }
    return parseIni(text, kind);
}

function staticCredentials(fields: Record<string, string>): AwsCredentials | undefined {
    const accessKeyId = nonEmpty(fields.aws_access_key_id);
    const secretAccessKey = nonEmpty(fields.aws_secret_access_key);
    if (accessKeyId === undefined || secretAccessKey === undefined) return undefined;
    const sessionToken = nonEmpty(fields.aws_session_token) ?? nonEmpty(fields.aws_security_token);
    return { accessKeyId, secretAccessKey, ...(sessionToken === undefined ? {} : { sessionToken }) };
}

function safeText(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (trimmed === "" || /[\x00-\x1f\x7f]/.test(trimmed)) return undefined;
    return trimmed;
}

function parseCredentialProcessOutput(profile: string, stdout: string): HostAwsCredentials {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        throw new Error(`credential_process for AWS profile "${profile}" returned invalid JSON`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(`credential_process for AWS profile "${profile}" did not return an object`);
    }
    const raw = parsed as Record<string, unknown>;
    const accessKeyId = safeText(raw.AccessKeyId);
    const secretAccessKey = safeText(raw.SecretAccessKey);
    if (accessKeyId === undefined || secretAccessKey === undefined) {
        throw new Error(`credential_process for AWS profile "${profile}" returned no usable credentials`);
    }
    const sessionToken = raw.SessionToken === undefined ? undefined : safeText(raw.SessionToken);
    if (raw.SessionToken !== undefined && raw.SessionToken !== null && sessionToken === undefined) {
        throw new Error(`credential_process for AWS profile "${profile}" returned an invalid session token`);
    }
    const expiration = raw.Expiration === undefined ? undefined : safeText(raw.Expiration);
    return {
        accessKeyId,
        secretAccessKey,
        ...(sessionToken === undefined ? {} : { sessionToken }),
        ...(expiration === undefined ? {} : { expiration }),
    };
}

function runCredentialProcess(profile: string, command: string, env: NodeJS.ProcessEnv): HostAwsCredentials {
    const hostEnv: Record<string, string> = {};
    for (const [name, value] of Object.entries(env)) {
        if (typeof value === "string") hostEnv[name] = value;
    }
    let stdout: string;
    try {
        stdout = execFileSync("/bin/sh", ["-c", command], {
            env: hostEnv,
            encoding: "utf8",
            timeout: 30_000,
            maxBuffer: 1024 * 1024,
            stdio: ["ignore", "pipe", "pipe"],
        });
    } catch {
        throw new Error(`credential_process for AWS profile "${profile}" failed`);
    }
    return parseCredentialProcessOutput(profile, stdout);
}

/** Resolves AWS credentials on the host, honoring environment, shared INI files and opt-in credential_process. */
export function resolveHostAwsCredentials(options: HostAwsCredentialsOptions = {}): HostAwsCredentials {
    const env = options.env ?? process.env;
    const home = options.home ?? nonEmpty(env.HOME) ?? homedir();
    const profile =
        nonEmpty(options.profile) ?? nonEmpty(env.AWS_PROFILE) ?? nonEmpty(env.AWS_DEFAULT_PROFILE) ?? "default";
    const credentialsPath = expandHome(
        nonEmpty(env.AWS_SHARED_CREDENTIALS_FILE) ?? path.join("~", ".aws", "credentials"),
        home,
    );
    const configPath = expandHome(nonEmpty(env.AWS_CONFIG_FILE) ?? path.join("~", ".aws", "config"), home);
    const credentialProfiles = readIniFile(credentialsPath, "credentials");
    const configProfiles = readIniFile(configPath, "config");
    const credentialProfile = credentialProfiles?.[profile] ?? {};
    const configProfile = configProfiles?.[profile] ?? {};
    const region =
        nonEmpty(env.AWS_REGION) ??
        nonEmpty(env.AWS_DEFAULT_REGION) ??
        nonEmpty(configProfile.region) ??
        nonEmpty(credentialProfile.region);
    const withRegion = (credentials: HostAwsCredentials): HostAwsCredentials => ({
        ...credentials,
        ...(region === undefined ? {} : { region }),
    });

    const envAccess = nonEmpty(env.AWS_ACCESS_KEY_ID);
    const envSecret = nonEmpty(env.AWS_SECRET_ACCESS_KEY);
    if (envAccess !== undefined && envSecret !== undefined) {
        const envToken = nonEmpty(env.AWS_SESSION_TOKEN) ?? nonEmpty(env.AWS_SECURITY_TOKEN);
        return withRegion({
            accessKeyId: envAccess,
            secretAccessKey: envSecret,
            ...(envToken === undefined ? {} : { sessionToken: envToken }),
        });
    }

    const processCommand = nonEmpty(configProfile.credential_process) ?? nonEmpty(credentialProfile.credential_process);
    if (processCommand !== undefined) {
        if (options.allowCredentialProcess !== true) {
            throw new Error(
                `AWS profile "${profile}" uses credential_process, which is disabled by default; ` +
                    "set allowCredentialProcess: true to opt in",
            );
        }
        return withRegion(runCredentialProcess(profile, processCommand, env));
    }

    const fromCredentialsFile = staticCredentials(credentialProfile);
    if (fromCredentialsFile !== undefined) return withRegion(fromCredentialsFile);
    const fromConfigFile = staticCredentials(configProfile);
    if (fromConfigFile !== undefined) return withRegion(fromConfigFile);

    throw new Error(`no AWS credentials found for profile "${profile}"`);
}
