// Private host attestation marker for an outer session: 0600, written outside every writable root and removed on exit.
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { canonicalPath, isInsideOrEqual } from "./git-discovery.ts";
import type { SandboxBackend, SandboxRules } from "./types.ts";

export interface AttestationMarker {
    version: 1;
    backend: SandboxBackend;
    agent: string;
    sessionRoot: string;
    pid: number;
    startedAt: string;
}

export interface MarkerWriter {
    write(info: AttestationMarker): void;
    remove(): void;
}

/** Refuses a marker path inside writable roots, the session temp folder or a secret. */
export function validateMarkerPath(markerFile: string, rules: SandboxRules): void {
    const real = canonicalPath(markerFile);
    if (rules.writableRoots.some((root) => isInsideOrEqual(real, root))) {
        throw new Error("attestation markerFile must not be inside a writable root");
    }
    if (isInsideOrEqual(real, rules.sessionTmp)) {
        throw new Error("attestation markerFile must not be inside the session temp folder");
    }
    if (rules.allSecrets.some((secret) => isInsideOrEqual(real, secret) || isInsideOrEqual(secret, real))) {
        throw new Error("attestation markerFile must not overlap a secret path");
    }
}

/** Creates the marker writer for one session. */
export function markerWriterFor(markerFile: string): MarkerWriter {
    let active = false;
    return {
        write(info) {
            const dir = path.dirname(markerFile);
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            const temp = `${markerFile}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
            const fd = openSync(temp, "wx", 0o600);
            try {
                writeSync(fd, `${JSON.stringify(info)}\n`);
            } finally {
                closeSync(fd);
            }
            chmodSync(temp, 0o600);
            renameSync(temp, markerFile);
            active = true;
        },
        remove() {
            if (!active) return;
            active = false;
            try {
                unlinkSync(markerFile);
            } catch {
                // Already gone or replaced by someone else.
            }
        },
    };
}
