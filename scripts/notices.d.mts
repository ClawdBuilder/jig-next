import type { Metafile } from "esbuild";

export const OVERRIDES: string;
export const ALLOWED_LICENSES: string[];

/** Whether an SPDX expression is allowed: one id, or ids joined by OR (one of them) or AND (all of them). */
export function licenseAllowed(expression: unknown, allowed?: string[]): boolean;

export interface BundledPackage {
    dir: string;
    name: string;
    version: string;
    license: string | undefined;
}

/** The npm packages whose files went into the bundles of these metafiles, in name order. */
export function bundledPackages(metafiles: Metafile[], root?: string): BundledPackage[];

/** The file that stands in for a package's missing license file. */
export function overrideFile(name: string, version: string, dir?: string): string;

export interface NoticesInput {
    /** What the notices are for, as in "Third-party notices for <title>". */
    title: string;
    metafiles: Metafile[];
    /** Committed notices files added as they are, such as a page's. */
    extra?: { title: string; file: string }[];
    root?: string;
    overrides?: string;
    allowed?: string[];
}

/** The notices for the bundles of `metafiles`. Throws, naming every package at fault, when a license is not allowed or
 *  no license text can be found. */
export function collectNotices(input: NoticesInput): string;

/** The packages a committed notices file lists in its "Packages" section. */
export function listedPackages(text: string): { name: string; version: string }[];

/** The problems of a committed notices file against the package-lock.json of the page it is for. */
export function noticesDrift(noticesFile: string, lockFile: string, required?: string[]): string[];
