// Standalone build entry. Jig loads configured providers without bundling any native connector.
import { daemonWatchBackend } from "../packages/daemon/src/watch-client.ts";
import { runGatewayMain } from "../packages/gateway/src/index.ts";

runGatewayMain(process.argv.slice(2), { watches: daemonWatchBackend }).catch((error) => {
    process.stderr.write(`jig-gateway: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
