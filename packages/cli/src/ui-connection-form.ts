// What a connection's form needs, read from the settings as they are: the person's own values and the company's, in the
// shape a draft is written in, with what is locked and the environments to pick from. A credential that holds a value is
// never in it: the form is told to keep it, and sends that word back.
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiConnectionForm, UiConnectionFormQuery, UiConnectionKind } from "@clawdbuilder/jig-ui";
import { mergedSection } from "./settings.ts";
import {
    cardId,
    forPage,
    getIn,
    hasConnection,
    KINDS,
    lockedValues,
    parseCardId,
    sectionOf,
    sectionPaths,
} from "./ui-connection-shape.ts";
import { environmentsOf } from "./ui-connections.ts";

/** The keys of `values` a section holds, each as a page may be given it. */
function valuesOf(kind: UiConnectionKind, section: unknown, environment: string | undefined): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const [key, path] of Object.entries(sectionPaths(kind, environment))) {
        const found = getIn(section, path);
        // The git section holds no credential, and a remote that ends in "token" is a name, not a secret.
        if (found !== undefined) values[key] = kind === "git" ? found : forPage(found, path);
    }
    return values;
}

/** The form of one card, or of a new connection of a kind. Undefined when there is no form for what was asked. */
export function connectionForm(jig: LoadedPolicyConfig, query: UiConnectionFormQuery): UiConnectionForm | undefined {
    const named = "id" in query ? parseCardId(query.id) : { kind: KINDS.find((one) => one === query.connector) };
    if (named?.kind === undefined) return undefined;
    const { kind } = named;
    const environment = "environment" in named ? named.environment : undefined;
    const name = sectionOf(kind);
    const own = Object.hasOwn(jig.sections, name) ? jig.sections[name] : undefined;
    const defaults = Object.hasOwn(jig.sectionDefaults, name) ? jig.sectionDefaults[name] : undefined;
    return {
        connector: kind,
        ...("id" in query ? { id: cardId(kind, environment) } : {}),
        ...(environment === undefined ? {} : { environment }),
        exists: hasConnection(kind, mergedSection(jig, name), environment),
        own: hasConnection(kind, own, environment),
        values: valuesOf(kind, own, environment),
        defaults: valuesOf(kind, defaults, environment),
        locked: lockedValues(jig.locks, kind, environment),
        environments: environmentsOf(jig),
        secretBackends: jig.secrets.backends.filter((backend) => !jig.secrets.disabledBackends.includes(backend)),
    };
}
