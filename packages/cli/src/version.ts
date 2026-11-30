// The version of this package, read from its own package.json so that there is one place to change it.
import { readFileSync } from "node:fs";

export const CLI_NAME = "@clawdbuilder/jig-cli";

export const CLI_VERSION: string = (
    JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;
