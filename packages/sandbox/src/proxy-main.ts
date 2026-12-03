// Standalone child-process entrypoint for the filtered network proxy. Spawned lazily by the OpenCode plugin (via
// `nodePath`) ONLY when `sandbox.network.mode === "filtered"`, keeping `jig-plugin.js` 100% free of `node:http`/`net`.
// Reads JSON `{ allowedDomains, deniedDomains }` from `JIG_SANDBOX_PROXY_CONFIG`, prints `{ socket, port }` on stdout,
// and shuts down cleanly on stdin EOF, SIGINT, or SIGTERM.
import { startSandboxProxy } from "./proxy.ts";

interface ProxyStartupConfig {
    allowedDomains?: string[];
    deniedDomains?: string[];
    listen?: "unix" | "tcp";
}

async function main(): Promise<void> {
    const raw = process.env.JIG_SANDBOX_PROXY_CONFIG ?? "{}";
    const config = JSON.parse(raw) as ProxyStartupConfig;
    const proxy = await startSandboxProxy({
        allowedDomains: Array.isArray(config.allowedDomains) ? config.allowedDomains : [],
        deniedDomains: Array.isArray(config.deniedDomains) ? config.deniedDomains : [],
        ...(config.listen === undefined ? {} : { listen: config.listen }),
    });
    process.stdout.write(
        `${JSON.stringify({
            ...(proxy.socketPath === undefined ? {} : { socket: proxy.socketPath }),
            ...(proxy.port === undefined ? {} : { port: proxy.port }),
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
    process.stdin.resume();
    process.stdin.once("end", shutdown);
    process.stdin.once("close", shutdown);
}

main().catch((error: unknown) => {
    process.stderr.write(`jig-sandbox-proxy: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
