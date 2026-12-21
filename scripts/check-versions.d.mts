export const WORKSPACE_GROUPS: string[];
/** A Jig package, whose pin must be Jig's version. */
export const JIG_PACKAGE: RegExp;
export const INSTALL_GUIDES: string[];
export const installCommand: RegExp;

export interface VersionConstant {
    /** Relative to the root. */
    file: string;
    name: string;
}

/** The constants that state Jig's version in the sources. */
export const VERSION_CONSTANTS: VersionConstant[];
export const PLUGIN_MANIFEST: string;
export const MARKETPLACE_MANIFEST: string;

/** The pattern of one constant (global): group 2 is its value. */
export function constantPattern(name: string): RegExp;

/** The workspace folders that hold a package.json, relative to the root, in order. */
export function workspaceFolders(root: string): string[];

/** Only local workspace links may provide Jig packages during dependency installation. */
export function workspaceLinkProblems(
    entries: Record<string, { name?: string; version?: string; link?: boolean; resolved?: string }>,
    workspaces: ReadonlyMap<string, string>,
): string[];

export interface CheckOptions {
    /** Default: `VERSION_CONSTANTS`. */
    constants?: VersionConstant[];
    /** Workspace folders that must ship a LICENSE. Default none. */
    licenses?: string[];
}

/** Every place that states Jig's version, as `[where, version]`, and the problems in finding them. */
export function statedVersions(
    root: string,
    options?: CheckOptions,
): { stated: [string, unknown][]; problems: string[] };

/** The workspace packages whose LICENSE is not the root one; those named in `required` must have one. */
/** The workspace folders whose package.json ships a LICENSE (`files` names it). */
export function shipsLicense(root: string): string[];
/** The workspace folders whose package.json ships a LICENSE (`files` names it). */
export function shipsLicense(root: string): string[];
export function licenseProblems(root: string, required?: string[]): string[];

export function check(root: string, options?: CheckOptions): { version: string; checked: number; problems: string[] };
