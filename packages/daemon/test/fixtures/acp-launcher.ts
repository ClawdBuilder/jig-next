// A launcher for the scripted ACP worker: the daemon starts the worker detached, and the worker owns the bidirectional
// ACP connection to its local peer. The launcher only names the fixture scenario, the private fixture folder and the
// session id; it knows no real agent.
import path from "node:path";
import type { AgentLauncher, RunEvent } from "@clawdbuilder/jig-protocol";

export const ACP_WORKER = path.join(import.meta.dirname, "acp-worker.mjs");
const SCENARIOS = new Set(["turn", "unsupported-load", "cancel", "peer-eof", "wrong-checkout", "wrong-protocol"]);
const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function acpLauncher(): AgentLauncher {
    return {
        agent: "acp",
        async preflight(spec) {
            const dir = spec.profile.dir;
            if (dir === undefined || !path.isAbsolute(dir)) return ["the ACP fixture needs an absolute directory"];
            const scenario = spec.profile.scenario ?? "turn";
            if (!SCENARIOS.has(scenario)) return [`unknown ACP fixture scenario ${scenario}`];
            return [];
        },
        command(spec) {
            const scenario = spec.profile.scenario ?? "turn";
            const dir = spec.profile.dir ?? "";
            const go = spec.profile.go;
            return {
                file: process.execPath,
                args: [
                    ACP_WORKER,
                    ...(spec.resumeSessionId === undefined ? [] : ["--session", spec.resumeSessionId, "--resume"]),
                    "--scenario",
                    scenario,
                    "--dir",
                    dir,
                    ...(go === undefined ? [] : ["--go", go]),
                ],
                env: {},
                ...(spec.resumeSessionId === undefined ? {} : { sessionId: spec.resumeSessionId }),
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
            if (command.sessionId === undefined) {
                if (
                    typeof init.sessionId !== "string" ||
                    !SESSION_ID.test(init.sessionId) ||
                    init.sessionId === spec.runId
                ) {
                    return "session";
                }
            } else if (init.sessionId !== command.sessionId) {
                return "session";
            }
            if (init.detail?.cwd !== spec.repo) return "cwd";
            const capabilities = init.detail?.clientCapabilities as
                | { fs?: { readTextFile?: unknown; writeTextFile?: unknown }; terminal?: unknown }
                | undefined;
            if (
                capabilities?.fs?.readTextFile !== false ||
                capabilities?.fs?.writeTextFile !== false ||
                capabilities?.terminal !== false
            ) {
                return "delegation";
            }
            return undefined;
        },
    };
}
