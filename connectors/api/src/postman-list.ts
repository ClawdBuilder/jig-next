// `postman_environments`: the environments a Postman API key can see, by name and id, so the person can map one in jig.json.
// The names, owners and dates come from Postman, where others write them, so the list goes between two markers like an answer.
import { checkTimeout } from "./ad-hoc.ts";
import type { ApiSettings } from "./config.ts";
import { framed, untrustedLines } from "@clawdbuilder/jig-runtime";
import { InputError } from "./engine/values.ts";
import type { Call } from "./params.ts";
import { WORKSPACE_ID } from "./sources/postman-api.ts";
import type { EnvironmentList } from "./sources/postman-api.ts";
import type { EnvironmentLister } from "./sources/source.ts";

/** The Postman cloud collection whose key lists the environments: the one named, or the only one. */
export function listerOf(
    settings: ApiSettings,
    call: Extract<Call, { action: "postman_environments" }>,
): { name: string; lister: EnvironmentLister } {
    checkTimeout(call.timeoutSec, settings.timeoutSec);
    if (call.workspace !== undefined && !WORKSPACE_ID.test(call.workspace)) {
        throw new InputError("workspace: must be the id of a Postman workspace (letters, digits and -)");
    }
    const listers = [...settings.collections.values()].flatMap((collection) =>
        collection.environmentLister === undefined
            ? []
            : [{ name: collection.name, lister: collection.environmentLister }],
    );
    const how = 'add one under api.collections as { "postman": { "cloud": "<id>", "apiKey": "<secret reference>" } }';
    if (call.collection !== undefined) {
        const found = listers.find((each) => each.name === call.collection);
        if (found !== undefined) return found;
        const names = listers.map((each) => each.name).join(", ") || "none";
        throw new InputError(
            `${call.collection} is not a Postman cloud collection. Postman cloud collections: ${names}`,
        );
    }
    const [only, ...others] = listers;
    if (only === undefined) throw new InputError(`No collection is a Postman cloud collection: ${how}`);
    if (others.length > 0) {
        const names = listers.map((each) => each.name).join(", ");
        throw new InputError(
            `Several Postman cloud collections (${names}): name the one whose key to use in collection`,
        );
    }
    return only;
}

/** The environments as the model reads them: one line each, with the name, the id and what else identifies it, framed with
 *  `tag`. */
export function environmentsText(
    name: string,
    workspace: string | undefined,
    list: EnvironmentList,
    tag: string,
): string {
    if (!list.ok) return `Could not list the Postman environments with the key of ${name}: ${list.reason}.`;
    const where = workspace === undefined ? "the key can see" : `in workspace ${workspace}`;
    const count = list.environments.length + list.more;
    const head = `Postman environments ${where}, with the key of ${name}: ${count} (names and ids only; values are never fetched)`;
    const lines = list.environments.map((entry) =>
        [
            `- ${entry.name} | ${entry.id}`,
            ...(entry.owner === undefined ? [] : [`owner ${entry.owner}`]),
            ...(entry.updatedAt === undefined ? [] : [`updated ${entry.updatedAt}`]),
        ].join(" | "),
    );
    const more = list.more > 0 ? [`... and ${list.more} more; give workspace to narrow the list`] : [];
    const use = `To use one, ask the person to add it to api.collections.${name}.postman.environments as { "Staging": "<id>" }, then call api refresh with collection ${name}.`;
    const shown =
        lines.length === 0 ? [] : framed(lines.flatMap(untrustedLines), "postman list", "names from Postman", tag);
    return [head, ...shown, ...more, ...(count === 0 ? [] : ["", use])].join("\n");
}
