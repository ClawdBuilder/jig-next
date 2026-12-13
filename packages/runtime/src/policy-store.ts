// The configuration of one runtime: the files, what connectors added from code, the sections, and the relay transports the
// `transports` section declares. It is read again only after code added something.
import { loadPolicyConfig, lockProblems } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig, PolicyAddition } from "@clawdbuilder/jig-policy";
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { createRelay } from "./relay.ts";
import { createSectionRegistry, isPolicyKey } from "./sections.ts";
import type { SectionReading, SectionRegistry } from "./sections.ts";
import { relayNames, relayOf, TRANSPORTS_SECTION, validateTransportsSection } from "./transports-section.ts";
import type { Transports } from "./transports.ts";

export interface PolicyStore {
    /** The configuration as it stands, with the relays it declares registered. */
    current(): LoadedPolicyConfig;
    /** Adds from code, checked like an extended file's entries; what is wrong becomes a configuration problem. */
    add(addition: PolicyAddition): void;
    readonly sections: SectionRegistry;
    section(name: string): SectionReading;
    /** Matches the relays to the plugins' transports again, after one was registered. */
    syncRelays(): void;
}

export interface PolicyStoreOptions {
    file: string;
    /** Sections to read as the person's own file's, instead of what it holds (see `RuntimeOptions.sectionOverrides`). */
    sectionOverrides?: Readonly<Record<string, Record<string, unknown>>>;
    transports: Transports;
    http: () => JigApi["http"];
}

export function createPolicyStore(options: PolicyStoreOptions): PolicyStore {
    const sections = createSectionRegistry();
    sections.register(TRANSPORTS_SECTION, validateTransportsSection);
    const additions: PolicyAddition[] = [];
    const relays = new Set<string>();
    const clashes = new Map<string, string>();
    let config: LoadedPolicyConfig | undefined;

    const overrides = Object.entries(options.sectionOverrides ?? {});
    for (const [name] of overrides) {
        if (isPolicyKey(name)) throw new Error(`sectionOverrides: "${name}" is Jig's own key, not a section`);
    }

    const loaded = (): LoadedPolicyConfig => {
        if (config !== undefined) return config;
        const read = loadPolicyConfig({ file: options.file, additions });
        if (overrides.length === 0) {
            config = read;
            return read;
        }
        // The person's own sections, with the drafts in place of what the file holds. A lock is held against them as
        // it is against the file, so a draft that breaks one is a problem here too.
        const replaced = Object.fromEntries(overrides);
        const sections = { ...read.sections, ...replaced };
        const problems = [...read.problems, ...lockProblems(read.locks, replaced, read.configFile)];
        config = { ...read, sections, problems };
        return config;
    };

    function syncRelays(): void {
        const declared = sections.read(TRANSPORTS_SECTION, loaded()).value;
        const { transports } = options;
        for (const name of relays) if (!transports.hasPlugin(name)) transports.unregister(name);
        relays.clear();
        transports.clearBlocked();
        for (const name of relayNames(declared)) {
            // A name both declared and registered by code is usable by neither: a request fails before sending.
            if (transports.hasPlugin(name)) {
                const message = `transport "${name}" is declared in ${TRANSPORTS_SECTION} in jig.json, but a connector registered the same name; one of them must go`;
                clashes.set(name, message);
            }
            const clash = clashes.get(name);
            if (clash !== undefined) {
                transports.block(name, clash);
                continue;
            }
            const relay = relayOf(declared, name);
            if (relay === undefined) continue;
            transports.register(name, createRelay(name, relay, { http: options.http }), "relay");
            relays.add(name);
        }
    }

    let synced: LoadedPolicyConfig | undefined;

    return {
        current() {
            const now = loaded();
            if (synced !== now) {
                synced = now;
                syncRelays();
            }
            return now;
        },
        add(addition) {
            additions.push(structuredClone(addition));
            config = undefined;
        },
        sections,
        section(name) {
            const reading = sections.read(name, loaded());
            if (name !== TRANSPORTS_SECTION || clashes.size === 0) return reading;
            return { value: reading.value, problems: [...reading.problems, ...clashes.values()] };
        },
        syncRelays,
    };
}
