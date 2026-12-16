// The service a `ci` call acts on: a service's own CI entry, or the job of one of its environments.
import type { Catalog, Service } from "../catalog.ts";
import { nearestName } from "../catalog.ts";
import { InputError, shortList, shown } from "../values.ts";
import type { CiConfig } from "./config.ts";

/** A service that has a CI entry: what the `ci` tool and the watch after a push act on. */
export interface CiService {
    name: string;
    repo?: string;
    /** The CI entry the call acts on: the service's own, or the job of the environment the call names. */
    ci: CiConfig;
    /** The environment whose job `ci` is. Without it, `ci` is the service's own entry. */
    environment?: string;
}

/** The Jig environment a read of a CI entry is in: the one the entry names, else `external`. The `ci` tool and the `ops-ci`
 *  watch both ask here, so a poll is judged where the same read by hand would be. */
export function ciReadEnvironment(service: CiService): string {
    return service.ci.environment ?? "external";
}

function ciServiceOf(service: Service): CiService | undefined {
    return service.ci === undefined
        ? undefined
        : { name: service.name, ...(service.repo === undefined ? {} : { repo: service.repo }), ci: service.ci };
}

/**
 * The service a `ci` call names. A name nobody configured, or a service without a CI entry, is invalid input, and the
 * message lists the services that have one, because the model has no other way to learn them.
 */
export function findCiService(catalog: Catalog, who: string, name: unknown, environment?: unknown): CiService {
    if (environment !== undefined && environment !== null) return findJobService(catalog, who, name, environment);
    const found = typeof name === "string" ? catalog.services.get(name) : undefined;
    const withCi = [...catalog.services.values()].flatMap((service) => ciServiceOf(service) ?? []);
    const named = withCi.map((service) => `${service.name} (${service.ci.system})`);
    const known = withCi.length === 0 ? "none have one" : shortList(named);
    if (found === undefined) {
        const near =
            typeof name === "string"
                ? nearestName(
                      name,
                      withCi.map((service) => service.name),
                  )
                : undefined;
        throw new InputError(
            `${who}: no service named ${shown(name, 30)}. Services with a ci entry: ${known}` +
                (known.endsWith("more)") ? ". Run ci services to list them all" : "") +
                (near === undefined ? "" : `. Did you mean ${near}?`),
        );
    }
    const service = ciServiceOf(found);
    if (service === undefined) {
        throw new InputError(
            `${who}: ${found.name} has no ci entry in the catalog. Services with a ci entry: ${known}`,
        );
    }
    return service;
}

/**
 * The service and environment a `ci` call names, and the environment's CI job. A name nobody configured, or an
 * environment with no job, is invalid input, and the message lists the ones there are.
 */
function findJobService(catalog: Catalog, who: string, name: unknown, environment: unknown): CiService {
    const found = typeof name === "string" ? catalog.services.get(name) : undefined;
    const jobsOf = (service: Service) => [...service.environments.values()].filter((entry) => entry.job !== undefined);
    if (found === undefined) {
        const known = [...catalog.services.values()].flatMap((service) =>
            jobsOf(service).length === 0
                ? []
                : [
                      `${service.name} (${jobsOf(service)
                          .map((entry) => entry.name)
                          .join(", ")})`,
                  ],
        );
        throw new InputError(
            `${who}: no service named ${shown(name, 30)}. Services with a CI job: ${known.length === 0 ? "none have one" : shortList(known)}`,
        );
    }
    const target = typeof environment === "string" ? found.environments.get(environment) : undefined;
    if (target === undefined) {
        throw new InputError(
            `${who}: ${found.name} has no environment ${shown(environment, 30)}. ` +
                `Known environments: ${shortList([...found.environments.keys()])}`,
        );
    }
    if (target.job === undefined) {
        const withJob = jobsOf(found).map((entry) => entry.name);
        throw new InputError(
            `${who}: ${found.name} has no CI job in ${target.name}. ` +
                `Environments with a CI job: ${withJob.length === 0 ? "none" : shortList(withJob)}`,
        );
    }
    return {
        name: found.name,
        ...(found.repo === undefined ? {} : { repo: found.repo }),
        ci: target.job,
        environment: target.name,
    };
}
