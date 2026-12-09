// @clawdbuilder/jig-mongo: Jig's `mongo` tool for MongoDB. Reads go through access lists and, in production, an index
// check; writes go only to test environments, after a preview. It knows no agent. Every public name is listed here; there is
// no `export *`, so adding to the surface is a line in this file.
export type { Backend, Connect, ConnectTarget } from "./backend.ts";
export { readMongo, settingsOf, validateMongoSection } from "./config.ts";
export type { Connection, MongoSettings, Route } from "./config.ts";
export { createMongoConnector, MONGO_VERSION } from "./connector.ts";
export { ACTION_NAMES as MONGO_ACTIONS } from "./params.ts";
export type { ActionName as MongoAction } from "./params.ts";
export type { SessionDeps } from "./session.ts";
export type { MongoOptions } from "./tool.ts";
