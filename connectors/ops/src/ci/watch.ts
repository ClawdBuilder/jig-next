// The watch kind `ops-ci`: waits in the background until a CI run ends, whatever the CI system. jig-core's watch engine
// calls `poll` on a timer, saves the state it returns, and sends the result to the agent once. Each spec says which
// system it is for, and the adapter of that system polls it. This kind was jig-git's `github`; the GitHub rules moved
// with it, and GitLab and Jenkins have probes of their own.
//
// The spec holds the name of a service and what to follow, never an address, a project or a job: each poll finds those
// in the catalog as it is now, so a watch always reads where the catalog says, and a saved watch file cannot point it
// elsewhere.
import type { JigApi, PollOutcome, WatchKind } from "@clawdbuilder/jig-protocol";
import { notSetUp } from "../catalog.ts";
import type { Ops } from "../context.ts";
import { newTag } from "../framing.ts";
import type { CiContext } from "./adapter.ts";
import { SYSTEMS } from "./adapters.ts";
import { describeConcourse } from "./concourse-watch.ts";
import type { ConcourseSpec } from "./concourse-watch.ts";
import type { GithubState } from "./github-checks.ts";
import { describeSpec as describeGithub } from "./github-watch.ts";
import type { GithubSpec } from "./github-watch.ts";
import { withReason } from "./failure.ts";
import { describeGitlab } from "./gitlab-watch.ts";
import type { GitlabSpec, PlainState } from "./gitlab-watch.ts";
import { describeJenkins } from "./jenkins-watch.ts";
import type { JenkinsSpec } from "./jenkins-watch.ts";
import { ciReadEnvironment, findCiService } from "./services.ts";
import type { CiService } from "./services.ts";
import { parseCiSpec, parseCiState } from "./watch-spec.ts";

export const CI_KIND = "ops-ci";

/** What a CI watch watches. Plain JSON, because it is saved with the watch. */
export type CiSpec = GithubSpec | GitlabSpec | JenkinsSpec | ConcourseSpec;
/** What the watch remembers between polls. Plain JSON. */
export type CiState = GithubState | PlainState;

export function describeSpec(spec: CiSpec): string {
    switch (spec.system) {
        case "github-actions":
            return describeGithub(spec);
        case "gitlab":
            return describeGitlab(spec);
        case "jenkins":
            return describeJenkins(spec);
        case "concourse":
            return describeConcourse(spec);
    }
}

/** What an adapter is given: the Jig API of the call, the settings and the clock, as the catalog and the options say
 *  they are now, and the tag of the frames of this one result. */
export function contextFor(jig: JigApi, ops: Ops, signal: AbortSignal | undefined): CiContext {
    const catalog = ops.catalog(jig);
    if (catalog === undefined) throw notSetUp();
    return {
        jig,
        gh: ops.gh,
        signal,
        ...(ops.options.timeoutMs === undefined ? {} : { timeoutMs: ops.options.timeoutMs }),
        now: () => ops.now(),
        pollSeconds: catalog.watch.pollSeconds,
        artifacts: catalog.artifacts,
        tag: newTag(),
    };
}

/** The CI entry or the job a spec names, in the catalog as it is now. */
function serviceOf(jig: JigApi, ops: Ops, spec: CiSpec): CiService {
    const catalog = ops.catalog(jig);
    if (catalog === undefined) throw notSetUp();
    const environment = spec.system === "github-actions" ? undefined : spec.environment;
    const service = findCiService(catalog, "ci watch", spec.service, environment);
    if (service.ci.system !== spec.system) {
        throw new Error(
            `${spec.service} now uses ${service.ci.system} for CI, so this ${spec.system} watch cannot go on`,
        );
    }
    return service;
}

/** One poll of a CI watch, through the adapter of the system the spec names. */
export async function pollCi(
    jig: JigApi,
    ops: Ops,
    spec: CiSpec,
    previous: CiState | undefined,
    signal: AbortSignal,
): Promise<PollOutcome<CiState>> {
    // A saved watch is read from a file, so the system in it is checked before it is used.
    if (!Object.hasOwn(SYSTEMS, spec.system))
        throw new Error(`a watch of CI system ${JSON.stringify(spec.system)} cannot be polled`);
    const service = serviceOf(jig, ops, spec);
    const context = contextFor(jig, ops, ops.joined(signal));
    try {
        return await SYSTEMS[spec.system].create(service, context).poll(spec, previous);
    } catch (error) {
        // What a server said about a failed poll is framed, as it is in a failed call.
        throw withReason(error, context.tag);
    }
}

/**
 * Registers the watch kind with Jig, so a runtime that runs watches can poll it. No tool action starts one yet: the
 * kind is here so that the day watches run, `ci watch` is an entry in the action list and a call to `watches.start`.
 * Each spec that action makes carries the `environment` of a job it follows (see GitlabSpec, JenkinsSpec and
 * ConcourseSpec); GitHub has no job. A poll is judged and masked in the environment the `ci` tool reads that CI in. The
 * spec and the state are checked each time they are read back (watch-spec.ts).
 */
export function registerCiWatch(api: JigApi, ops: Ops): void {
    const kind: WatchKind<CiSpec, CiState> = {
        kind: CI_KIND,
        plugin: "ops",
        // A run takes minutes, and a poll is a few small reads. Each system also says how long to wait at least.
        intervalMs: 30_000,
        tool: "ci",
        parseSpec: (raw) => parseCiSpec(raw, ops.now()),
        parseState: parseCiState,
        environment: (spec) => ciReadEnvironment(serviceOf(api, ops, spec)),
        describe: describeSpec,
        poll: (spec, state, signal) => pollCi(api, ops, spec, state, signal),
    };
    api.watches.registerKind(kind);
}
