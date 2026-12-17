// A separate supervisor gives runOuterSession an inherited pair of pipes. Only ACP bytes use them.
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadPolicyConfig } from "../../packages/policy/src/index.ts";
import { runOuterSession } from "../../packages/sandbox/src/session.ts";

const [program, port, root] = process.argv.slice(2);
const configDir = path.join(root, "config");
const stateDir = path.join(root, "state");
const profile = path.join(root, "profile");
const config = loadPolicyConfig({ file: path.join(configDir, "jig.json") });
const env = { HOME: process.env.HOME, PATH: "/usr/bin:/bin", JIG_CONFIG_DIR: configDir, JIG_STATE_DIR: stateDir };
const markerFile = path.join(root, "marker");
if (process.platform !== "linux" || config.sandbox.network.mode !== "off")
    throw new Error("requires Linux with network off");

const result = await runOuterSession({
    sessionRoot: process.cwd(),
    agent: "opencode",
    argv: [program, "acp"],
    config,
    configDir,
    stateDir,
    markerFile,
    env,
    extraWritableRoots: [profile],
    sandboxEnv: {
        HOME: profile,
        XDG_CONFIG_HOME: path.join(profile, ".config"),
        XDG_DATA_HOME: path.join(profile, ".local/share"),
        XDG_STATE_HOME: path.join(profile, ".local/state"),
    },
    llmProxy: {
        provider: "openai",
        credential: readFileSync(path.join(stateDir, "run-streams", "example-credential"), "utf8"),
        upstreamUrl: `http://127.0.0.1:${port}`,
        allowInsecureLoopback: true,
        allowedModels: ["example-model"],
    },
    gatewayCommand: {
        program: process.execPath,
        args: [path.join(import.meta.dirname, "gateway.mjs")],
        env: { ...env, HOME: root },
    },
});
if (result.code !== 0 || result.audit.removed.length !== 0) throw new Error("sandboxed ACP session failed");
