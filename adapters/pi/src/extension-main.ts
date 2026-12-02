// The Pi extension of `@clawdbuilder/jig-pi`, bundled to `dist/jig-pi.mjs`, which the package's `pi.extensions` names.
// This is the one entry that may reach the gateway, the runtime and the connectors: `src/index.ts` never imports it or
// anything under `src/extension/`, so `jig` commands stay light.
import { createJigPiExtension } from "./extension/extension.ts";
import type { PiExtensionApi } from "./extension/pi-types.ts";

export default function jigPiExtension(pi: PiExtensionApi): void {
    createJigPiExtension()(pi);
}
