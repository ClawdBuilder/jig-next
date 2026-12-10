import type { Metafile, Plugin } from "esbuild";

/** The repository's root folder. */
export const ROOT: string;
/** Gives an ES module bundle the `require` that a CommonJS dependency asks for Node modules with. */
export const REQUIRE_BANNER: string;
/** Whether a specifier names a Node built-in. */
export function isBuiltin(specifier: string): boolean;
/** Empties a folder a build owns. */
export function cleanOut(dir: string): void;
/** Leaves a package unresolved, as on a clean checkout, when Node's lookup finds it above this repository. */
export const confineToRepo: Plugin;
/** How a module of this repository reads its own version. */
export const PACKAGE_JSON_READ: string;
/** Writes the version into a module of this repository that reads it from its package.json. */
export const inlinePackageVersion: Plugin;
/** The folder of the npm package a file belongs to, or undefined for a file of this repository. */
export function packageDirOf(file: string): string | undefined;
/** The folders of the npm packages whose files went into a bundle. */
export function packageDirsOf(metafile: Metafile, root?: string): string[];
/** The optional peer dependencies of the packages in a bundle. */
export function optionalPeersOf(metafile: Metafile, root?: string): string[];
/** Fails unless every import a bundle leaves for run time is a Node built-in, or an optional peer it `require`s. */
export function assertSelfContained(metafile: Metafile, options?: { label?: string; optional?: string[] }): void;
/** Fails when a built file still reads a package.json beside it at run time. */
export function assertNoRuntimePackageJsonRead(files: string[]): void;
/** The JavaScript files a build wrote, as absolute paths. */
export function outputFiles(metafile: Metafile): string[];
