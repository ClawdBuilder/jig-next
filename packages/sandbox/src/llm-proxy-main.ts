// Standalone program entry for the host LLM auth proxy (`dist/jig-llm-proxy.mjs`). Reads JSON config from
// `--config <file>`, `JIG_LLM_PROXY_CONFIG_FILE`, `JIG_LLM_PROXY_CONFIG`, or stdin; prints one JSON line with the
// private socket/port, dummy credential and sandbox env; stops cleanly on SIGTERM, SIGINT or stdin EOF.
import { readFileSync } from "node:fs";
import { startLlmProxy } from "./llm-proxy.ts";
import type { LlmProxyOptions } from "./llm-proxy.ts";

function parseConfig(raw: string): LlmProxyOptions {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new TypeError("the LLM proxy config must be a JSON object");
    }
    return parsed as LlmProxyOptions;
}

function readFileConfig(file: string): LlmProxyOptions {
    return parseConfig(readFileSync(file, "utf8"));
}

function configFileArgument(argv: readonly string[]): string | undefined {
    let file: string | undefined;
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg !== "--config") throw new Error(`unexpected argument: ${arg ?? ""}`);
        const value = argv[index + 1];
        if (value === undefined || value === "") throw new Error("--config needs a path");
        file = value;
        index++;
    }
    return file;
}

function loadConfig(argv: readonly string[]): { config: unknown; fromStdin: boolean } {
    const argFile = configFileArgument(argv);
    if (argFile !== undefined) return { config: readFileConfig(argFile), fromStdin: false };
    const envFile = process.env.JIG_LLM_PROXY_CONFIG_FILE;
    if (envFile !== undefined && envFile !== "") return { config: readFileConfig(envFile), fromStdin: false };
    const envConfig = process.env.JIG_LLM_PROXY_CONFIG;
    if (envConfig !== undefined && envConfig !== "") {
        return { config: parseConfig(envConfig), fromStdin: false };
    }
    return { config: parseConfig(readFileSync(0, "utf8")), fromStdin: true };
}

async function main(): Promise<void> {
    let loaded: { config: unknown; fromStdin: boolean };
    try {
        loaded = loadConfig(process.argv.slice(2));
    } catch (error) {
        process.stderr.write(`jig-llm-proxy: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 2;
        return;
    }
    const proxy = await startLlmProxy(loaded.config as LlmProxyOptions);
    process.stdout.write(
        `${JSON.stringify({
            ...(proxy.socketPath === undefined ? {} : { socketPath: proxy.socketPath }),
            ...(proxy.port === undefined ? {} : { port: proxy.port }),
            dummyCredential: proxy.dummyCredential,
            env: proxy.env,
        })}\n`,
    );

    let closing = false;
    const shutdown = (): void => {
        if (closing) return;
        closing = true;
        void proxy.close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    if (!loaded.fromStdin) {
        process.stdin.resume();
        process.stdin.once("end", shutdown);
        process.stdin.once("close", shutdown);
    }
}

main().catch((error: unknown) => {
    process.stderr.write(`jig-llm-proxy: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
