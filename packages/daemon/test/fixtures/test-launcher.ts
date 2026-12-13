// A launcher for the fake agent: what the daemon is handed in place of a real agent's. Its profile names the fake's mode
// and go file. Mode `fds` starts `sleep` instead, so a test can see which descriptors an agent is given.
import path from "node:path";
import type { AgentLauncher, LaunchSpec, RunEvent } from "@clawdbuilder/jig-protocol";

export const FAKE_AGENT = path.join(import.meta.dirname, "fake-agent.mjs");

export interface TestLauncherOptions {
    /** Problems the preflight reports. */
    problems?: (spec: LaunchSpec) => string[];
    /** What the launcher adds to the environment. */
    additions?: Record<string, string>;
}

export function testLauncher(options: TestLauncherOptions = {}): AgentLauncher & { preflights: LaunchSpec[] } {
    const preflights: LaunchSpec[] = [];
    return {
        agent: "fake",
        preflights,
        async preflight(spec) {
            preflights.push(spec);
            return options.problems?.(spec) ?? [];
        },
        command(spec) {
            const mode = spec.profile.mode ?? "complete";
            const sessionId = spec.resumeSessionId ?? spec.runId;
            if (mode === "fds") return { file: "/bin/sh", args: ["-c", "exec sleep 30"], env: {}, sessionId };
            return {
                file: process.execPath,
                args: [FAKE_AGENT, mode, sessionId, spec.profile.go ?? ""],
                env: options.additions ?? {},
                sessionId,
            };
        },
        parseLine(line): RunEvent | undefined {
            let value: Record<string, unknown>;
            try {
                value = JSON.parse(line) as Record<string, unknown>;
            } catch {
                return undefined;
            }
            if (typeof value !== "object" || value === null) return undefined;
            const sessionId = typeof value.session === "string" ? { sessionId: value.session } : {};
            if (value.type === "init") return { kind: "init", ...sessionId, detail: value };
            if (value.type !== "result") return { kind: "other" };
            return {
                kind: "result",
                ...sessionId,
                ok: value.ok === true,
                usage: value.usage as RunEvent["usage"] & object,
                ...(typeof value.denials === "number" ? { denials: value.denials } : {}),
                ...(typeof value.summary === "string" ? { summary: value.summary } : {}),
                ...(typeof value.failure === "string" ? { failure: value.failure } : {}),
            };
        },
        attest(init, spec, command) {
            if (init.detail?.governed !== true) return "governed";
            if (init.sessionId !== command.sessionId) return "session";
            if (init.detail?.cwd !== spec.repo) return "cwd";
            return undefined;
        },
    };
}
