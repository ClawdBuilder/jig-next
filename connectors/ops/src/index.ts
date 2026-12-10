// @clawdbuilder/jig-ops: Jig's `ci`, `deploy` and `runtime` tools for the services of an ops catalog. CI runs, deploy
// plans (a write asks first, and production is never deployed to) and reads of a service's pods. It knows no agent. Every
// public name is listed here; there is no `export *`, so adding to the surface is a line in this file.
export { OPS_REPLACE, readOps, validateOps } from "./catalog.ts";
export type { Catalog, Environment, Service } from "./catalog.ts";
export { createOpsConnector, OPS_VERSION } from "./connector.ts";
export type { OpsOptions } from "./context.ts";
export { CI_KIND } from "./ci/watch.ts";
export { KIND as ROLLOUT_KIND } from "./watch.ts";
