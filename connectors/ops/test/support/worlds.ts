// Worlds for the deploy tests: what the fake kubectl and helm answer when a service runs one version and a deploy is asked for.
//
//   orders-api in staging   a stateful set of two pods, deployed with helm
//   billing in staging      a deployment of two pods, deployed with kubectl set image
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { list, pod, workload } from "./fixtures.ts";
import type { World } from "./fake-programs.ts";
import { setupHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";
import { section } from "./section.ts";
import type { Raw } from "./section.ts";
import { readOps } from "../../src/catalog.ts";
import type { OpsOptions } from "../../src/index.ts";
import { installFakeJig } from "./fake-jig.ts";
import { installFakePrograms } from "./fake-programs.ts";
import type { Rig } from "./rig.ts";

/** The exact version of the chart of orders-api: a chart of a repository is deployed at one, and the catalog must name it. */
export const CHART_VERSION = "0.3.1";

/**
 * A copy of a section where every Helm deploy of a chart of a repository or an address has a `chartVersion`, as the catalog
 * requires. A deploy that has one, or that deploys a local chart, is left as it is.
 */
export function versioned(raw: Raw): Raw {
    const copy = structuredClone(raw);
    const services = (copy.services ?? {}) as Record<string, { environments?: Record<string, { deploy?: Raw }> }>;
    for (const service of Object.values(services)) {
        for (const environment of Object.values(service.environments ?? {})) {
            const deploy = environment.deploy;
            if (deploy?.method !== "helm" || deploy.chartVersion !== undefined) continue;
            if (typeof deploy.chart === "string" && !path.isAbsolute(deploy.chart)) deploy.chartVersion = CHART_VERSION;
        }
    }
    return copy;
}

/** Files helm may read: a chart folder, a chart archive and two values files, in a folder no agent writes (the system's). */
export interface ChartWorld {
    folder: string;
    /** A chart folder with a Chart.yaml and a template. */
    chart: string;
    /** A chart archive. */
    archive: string;
    values: string;
    otherValues: string;
    /** Rewrites a file of the chart folder. */
    edit(file: string, text: string): void;
    remove(): void;
}

export function chartWorld(): ChartWorld {
    const folder = mkdtempSync(path.join(tmpdir(), "jig-ops-chart-"));
    const chart = path.join(folder, "orders-api");
    mkdirSync(path.join(chart, "templates"), { recursive: true });
    writeFileSync(path.join(chart, "Chart.yaml"), "apiVersion: v2\nname: orders-api\nversion: 0.3.1\n");
    writeFileSync(path.join(chart, "templates", "deployment.yaml"), "kind: Deployment\n");
    const archive = path.join(folder, "orders-api-0.3.1.tgz");
    writeFileSync(archive, "not really a tarball");
    const values = path.join(folder, "values-staging.yaml");
    writeFileSync(values, "replicaCount: 2\n");
    const otherValues = path.join(folder, "values-other.yaml");
    writeFileSync(otherValues, "replicaCount: 9\n");
    return {
        folder,
        chart,
        archive,
        values,
        otherValues,
        edit: (file, text) => writeFileSync(path.join(chart, file), text),
        remove: () => rmSync(folder, { recursive: true, force: true }),
    };
}

/** The default harness, with every section it is given made valid for a chart of a repository (see `versioned`). */
export function deployHarness(options: OpsOptions = {}): Harness {
    const h = setupHarness(options);
    const configure = h.configure;
    h.configure = (raw = section()) => configure(versioned(raw));
    h.configure();
    return h;
}

/** What helm prints for a good upgrade. */
export const UPGRADED =
    'Release "orders-api" has been upgraded. Happy Helming!\nNAME: orders-api\nLAST DEPLOYED: Thu Oct 15 09:00:00 2026\nNAMESPACE: orders-staging\nSTATUS: deployed\nREVISION: 5\n';

/** orders-api in staging, with both pods ready on `tag`. */
export function orders(tag = "1.4.2", more: World = {}): World {
    return {
        pods: list(pod("orders-api-0", { tag }), pod("orders-api-1", { tag })),
        workloads: list(workload("orders-api", { tag })),
        helmUpgrade: { stdout: UPGRADED },
        ...more,
    };
}

/** billing in staging, with both pods ready on `tag`, and the deployment's spec as `kubectl get deployment/billing` prints it. */
export function billing(tag = "2.0.0", more: World = {}): World {
    return {
        pods: list(pod("billing-0", { service: "billing", tag }), pod("billing-1", { service: "billing", tag })),
        workloads: list(workload("billing", { service: "billing", kind: "Deployment", tag })),
        workload: { stdout: workload("billing", { service: "billing", kind: "Deployment", tag }) },
        setImage: { stdout: "deployment.apps/billing image updated\n" },
        ...more,
    };
}

export const ORDERS = { service: "orders-api", environment: "staging" };
export const BILLING = { service: "billing", environment: "staging" };

/** The argument list `helm upgrade` is started with for orders-api in staging. */
export const upgradeArgs = (version: string): string[] => [
    "upgrade",
    "--install",
    "orders-api",
    "deploy/chart",
    "--kube-context",
    "test-cluster",
    "--namespace",
    "orders-staging",
    "--version",
    CHART_VERSION,
    "--set-string",
    `image.tag=${version}`,
    "--wait=false",
];

/** The argument list `kubectl set image` is started with for billing in staging. */
export const setImageArgs = (image: string): string[] => [
    "--request-timeout=50s",
    "--context=test-cluster",
    "--namespace=billing-staging",
    "set",
    "image",
    "deployment/billing",
    `billing=${image}`,
];

/**
 * The rig of the module tests (see rig.ts), on the section made valid for a chart of a repository: a fake Jig API, the fake
 * kubectl and helm, and the catalog.
 */
export function deployRig(): Rig {
    const jig = installFakeJig();
    const cluster = installFakePrograms();
    jig.useProgramsIn(cluster.bin, cluster.env);
    const { catalog } = readOps(versioned(section()));
    if (catalog === undefined) throw new Error("the default section is not valid");
    const environment = (service = "orders-api", name = "staging") => {
        const found = catalog.services.get(service)?.environments.get(name);
        if (found === undefined) throw new Error(`no environment ${service}/${name}`);
        return found;
    };
    const target = (service?: string, name?: string) => {
        const found = environment(service, name).kubernetes;
        if (found === undefined) throw new Error("no Kubernetes runtime");
        return found;
    };
    return {
        jig,
        cluster,
        catalog,
        environment,
        target,
        kube: (chosen = target(), signal) => ({ jig: jig.api, target: chosen, signal, kubeconfig: [], env: {} }),
        close() {
            cluster.remove();
        },
    };
}
