// `ci watch`: starts a background watch of a run, a check or a pull request. One action for every CI system, so each
// system's own finish lines (see the `*-watch.ts` files) are behind the same four words:
//
//   until      GitHub Actions                        GitLab      Jenkins    Concourse
//   finished   the required checks, or the run       pipeline    build      build
//   check      one check                             one job     one stage  -
//   merged, approved   the pull request              -           -          -
//
// What a system cannot do is refused with what it can. The spec holds names and ids that were checked here and are checked
// again by the kind (watch-spec.ts), and never an address, a project or a job: each poll finds those in the catalog.
import { InputError, shortList } from "../values.ts";
import type { Outcome } from "../values.ts";
import { startWatch, watchTimes } from "../watch-start.ts";
import { WATCH_UNTIL } from "./adapter.ts";
import type { CiContext, CiSystemInfo, Params, WatchUntil } from "./adapter.ts";
import { isFullSha } from "./check.ts";
import { concourseApi } from "./concourse-api.ts";
import type { CiService } from "./services.ts";
import type { WatchSettings } from "./settings.ts";
import { CI_KIND, describeSpec } from "./watch.ts";
import type { CiSpec } from "./watch.ts";

/** A `watch` call as the parameters were checked one by one. */
export interface WatchCall {
    service: CiService;
    info: CiSystemInfo;
    params: Params;
}

const WHO = "ci watch";

function refuse(message: string): never {
    throw new InputError(`${WHO}: ${message}`);
}

/** Refuses an `until` the system has no such thing for, before its other parameters are looked at. */
export function checkUntil(info: CiSystemInfo, service: string, value: unknown): void {
    if (value === undefined || value === null) return;
    const can = `${info.label} (${service}) supports until: ${shortList(info.until)}`;
    if (!(WATCH_UNTIL as readonly unknown[]).includes(value)) refuse(`until must be one of its names. ${can}`);
    if ((info.until as readonly unknown[]).includes(value)) return;
    const why =
        info.system === "concourse" && value === "check"
            ? "Concourse has no stages, so there is no check to wait for"
            : `${info.label} has no pull requests here to wait for`;
    refuse(`${why}. ${can}`);
}

/** What names the run on GitHub: one of the four, and a commit may say more about a pull request. */
function checkGithub(params: Params, until: WatchUntil): void {
    const { number, branch, sha, run_id } = params;
    if (until === "merged" || until === "approved") {
        if (number === undefined) refuse(`until ${until} needs number, the pull request`);
        if (branch !== undefined || sha !== undefined || run_id !== undefined) {
            refuse(`until ${until} takes number, and no branch, sha or run_id`);
        }
        return;
    }
    if (until === "check" && run_id !== undefined) refuse("until check takes number, branch or sha, not run_id");
    const named = [number, branch, number === undefined ? sha : undefined, run_id].filter((one) => one !== undefined);
    if (named.length !== 1 || (run_id !== undefined && sha !== undefined)) {
        refuse("give one of number, branch, sha and run_id (a sha may go with number)");
    }
}

/** The rules between the parameters, and the times filled in. Every problem is an `InputError`. */
export function checkWatchCall({ service, info, params }: WatchCall, settings: WatchSettings): Params {
    const until = params.until ?? "finished";
    if (until === "check" && params.check === undefined) refuse("until check needs check, the name of it");
    if (until !== "check" && params.check !== undefined) refuse('check goes with until: "check"');
    if (params.sha !== undefined && !isFullSha(params.sha)) {
        refuse("sha must be the whole commit id (40 characters): it is compared with what the CI system says");
    }
    if (info.system === "github-actions") checkGithub(params, until);
    if (info.system === "gitlab") {
        const named = [params.branch, params.sha, params.run_id].filter((one) => one !== undefined);
        if (named.length !== 1) refuse(`${service.name} is on GitLab CI: give one of branch, sha and run_id`);
    }
    return { ...params, until, ...watchTimes(WHO, params, settings) };
}

/** The value as a field of a spec, left out when there is none: a spec is plain JSON. */
const field = <Name extends string, Value>(name: Name, value: Value | undefined): { [key in Name]?: Value } =>
    value === undefined ? {} : ({ [name]: value } as { [key in Name]: Value });

/** What to watch, and what the agent must know of how it is found. */
async function specOf({ service, params }: WatchCall, ctx: CiContext): Promise<{ spec: CiSpec; note?: string }> {
    const { number, branch, sha, run_id, check = "" } = params;
    const until = params.until ?? "finished";
    const { ci, name } = service;
    const place = { service: name, ...field("environment", service.environment) };
    const since = ctx.now();
    switch (ci.system) {
        case "github-actions": {
            const spec = { system: ci.system, service: name, ...field("pr", number), ...field("branch", branch) };
            const at = { ...spec, ...field("sha", sha) };
            if (until === "merged" || until === "approved")
                return { spec: { ...spec, finish: { kind: "pr", state: until } } };
            if (until === "check") return { spec: { ...at, finish: { kind: "check", name: check } } };
            if (run_id !== undefined) return { spec: { ...spec, runId: run_id, finish: { kind: "run" } } };
            return { spec: { ...at, finish: { kind: "required" } } };
        }
        case "gitlab": {
            const spec: CiSpec = {
                system: ci.system,
                ...place,
                ...field("ref", branch),
                ...field("sha", sha),
                ...field("pipelineId", run_id),
                finish: until === "check" ? { kind: "jobs", names: [check] } : { kind: "pipeline" },
                since,
            };
            const note =
                "It follows the first pipeline created from now on. For one there is already, give run_id or sha.";
            return branch === undefined ? { spec } : { spec, note };
        }
        case "jenkins": {
            const spec: CiSpec = {
                system: ci.system,
                ...place,
                ...field("build", run_id),
                finish: until === "check" ? { kind: "stages", names: [check] } : { kind: "build" },
                since,
            };
            return run_id === undefined ? { spec, note: NEXT_BUILD } : { spec };
        }
        case "concourse": {
            const spec = { system: ci.system, ...place, finish: { kind: "build" as const } };
            if (run_id !== undefined) return { spec: { ...spec, build: String(run_id) } };
            const newest = (await concourseApi(ci, ctx).builds(1))[0];
            return { spec: { ...spec, after: newest?.id ?? 0 }, note: NEXT_BUILD };
        }
    }
}

const NEXT_BUILD = "It follows the first build started from now on. For one there is already, give run_id.";

export async function startCiWatch(call: WatchCall, ctx: CiContext): Promise<Outcome> {
    const { spec, note } = await specOf(call, ctx);
    const { timeoutMinutes = 0, stallMinutes = 0 } = call.params;
    return startWatch(ctx.jig, { kind: CI_KIND, spec, timeoutMinutes, stallMinutes }, describeSpec(spec), note);
}

/** The spec for a watch after a successful CI write whose reply named the run, pipeline or build it started. */
export function watchSpecForWrite(
    call: { service: CiService },
    details: Readonly<Record<string, unknown>>,
    since: number,
): CiSpec | undefined {
    const { service } = call;
    const place = {
        service: service.name,
        ...(service.environment === undefined ? {} : { environment: service.environment }),
    };
    switch (service.ci.system) {
        case "github-actions": {
            const runId = details.run;
            if (typeof runId !== "number" || !Number.isSafeInteger(runId) || runId < 1) return undefined;
            return { system: "github-actions", service: service.name, runId, finish: { kind: "run" } };
        }
        case "gitlab": {
            const pipelineId = details.pipeline;
            if (typeof pipelineId !== "number" || !Number.isSafeInteger(pipelineId) || pipelineId < 1) return undefined;
            return { system: "gitlab", ...place, pipelineId, finish: { kind: "pipeline" }, since };
        }
        case "concourse": {
            const build = details.build;
            if (typeof build !== "string" || !/^[0-9]{1,10}(?:\.[0-9]{1,5})?$/.test(build)) return undefined;
            return { system: "concourse", ...place, build, finish: { kind: "build" } };
        }
        default:
            return undefined;
    }
}
