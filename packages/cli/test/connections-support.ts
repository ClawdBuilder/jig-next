// Helpers for the tests of the Connections list: a machine whose jig.json is given, and finders that fail with a message.
import assert from "node:assert/strict";
import path from "node:path";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiConnectionRow, UiConnections, UiConnectionSection, UiSettingValue } from "@clawdbuilder/jig-ui";
import { connectionsOf } from "../src/ui-connections.ts";
import { machine } from "./support.ts";

export const ALL_BACKENDS = ["pass", "env", "file", "cmd", "keychain", "op"];

/** A machine whose `jig.json` is `own`, extending a company file when there is one. */
export function setup(own: Record<string, unknown>, company?: Record<string, unknown>) {
    const m = machine();
    const extended = company === undefined ? {} : { extends: m.put(path.join(m.root, "company.json"), company) };
    m.settings({ ...extended, ...own });
    const look = (env: NodeJS.ProcessEnv = m.env, touched?: string[]): UiConnections =>
        connectionsOf(loadPolicyConfig({ file: m.files.jig }), env, m.home, touched);
    return { m, look };
}

export function sectionOf(connections: UiConnections, name: string): UiConnectionSection {
    const found = connections.sections.find((one) => one.name === name);
    assert.ok(found, `a section named ${name}`);
    return found;
}

export function rowOf(section: UiConnectionSection, rowPath: string): UiConnectionRow {
    const found = section.rows.find((one) => one.path === rowPath);
    assert.ok(found, `a row named ${rowPath}`);
    return found;
}

export function valueIn(row: UiConnectionRow, valuePath: string): UiSettingValue {
    const found = row.values.find((one) => one.path === valuePath);
    assert.ok(found, `a value named ${valuePath}`);
    return found;
}
