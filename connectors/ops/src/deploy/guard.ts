// What stops a deploy or a rollback before anyone is asked, beyond the kind of the environment (see plan.ts): the places the
// catalog shares with production, and the files helm would read. The same answer serves classify, preview and execute, so
// a call that is refused is refused the same way each time, and execute holds when the tool runs without Jig's check.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import type { Catalog, Environment } from "../catalog.ts";
import { chartProblem } from "./chart.ts";
import { refusal } from "./plan.ts";

/** What a deploy is judged against: the Jig API (which knows every kind), the catalog, and the folders the call runs in. */
export interface Where {
    jig: JigApi;
    catalog: Catalog;
    /** The working folder of the call: the agent's workspace, whose files helm must not read. */
    cwd: string | undefined;
    /** The home folder, where kubectl keeps its default kubeconfig. */
    home: string | undefined;
}

/**
 * Why this environment may not be changed because the catalog also gives its cluster to production, or undefined. A staging
 * entry copied from production and left with production's context and namespace is the way a deploy reaches production by
 * mistake, and no name or kind in the catalog would show it: the pair of context and namespace does. A Helm release of the
 * same name in that pair is the same release, so the pair settles it. Production here is what Jig counts as production,
 * which includes a name nobody defined.
 */
export function overlapRefusal(env: Environment, where: Pick<Where, "jig" | "catalog">): string | undefined {
    const mine = env.kubernetes;
    if (mine === undefined) return undefined;
    for (const service of where.catalog.services.values()) {
        for (const other of service.environments.values()) {
            const theirs = other.kubernetes;
            if (other.service === env.service && other.name === env.name) continue;
            if (theirs === undefined || where.jig.environments.kindOf(other.name) !== "production") continue;
            if (theirs.context !== mine.context || theirs.namespace !== mine.namespace) continue;
            const release =
                env.deploy?.method === "helm" &&
                other.deploy?.method === "helm" &&
                env.deploy.release === other.deploy.release
                    ? ` and the same Helm release, ${env.deploy.release}`
                    : "";
            return (
                `${env.service} in ${env.name} is in the same cluster context and namespace (${mine.context}, ${mine.namespace})` +
                `${release} as ${other.service} in ${other.name}, which Jig counts as production: fix "context" or ` +
                '"namespace" in the ops catalog of jig.json (runtime.kubernetes)'
            );
        }
    }
    return undefined;
}

/**
 * Why a deploy or a rollback may not run in this environment, or undefined when it may: what its kind allows, whether it
 * shares a place with production, and for a deploy whether the chart and values file of a Helm method are where the agent
 * could have written them.
 */
export function writeRefusal(action: "run" | "rollback", env: Environment, where: Where): string | undefined {
    const kind = where.jig.environments.kindOf(env.name);
    const why = refusal(action, env, kind) ?? overlapRefusal(env, where);
    if (why !== undefined || action !== "run" || env.deploy?.method !== "helm") return why;
    return chartProblem(where.jig, env.deploy, where.cwd);
}
