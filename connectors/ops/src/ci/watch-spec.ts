// The spec and the state of an `ops-ci` watch, read back. Both are plain JSON out of a file, and a spec also comes over the
// daemon's socket, so each value is held to what a `ci` call may say (check.ts) before any of it can be part of an address:
// a pull request number is a number, never `1/../..`. What a spec names is not looked up here: the service, its repository and
// its job are the catalog's, as it is at each poll.
import { saved, isCount, isPast } from "../saved.ts";
import type { Saved } from "../saved.ts";
import { isObject } from "../values.ts";
import {
    isEnvironmentName,
    isFullSha,
    isLine,
    isRefname,
    isWhole,
    MAX_LINE_CHARS,
    MAX_REF_CHARS,
    MAX_SERVICE_CHARS,
} from "./check.ts";
import type { ConcourseSpec, ConcourseState } from "./concourse-watch.ts";
import type { GithubState } from "./github-checks.ts";
import type { Finish, GithubSpec } from "./github-watch.ts";
import type { GitlabFinish, GitlabSpec } from "./gitlab-watch.ts";
import type { JenkinsFinish, JenkinsSpec } from "./jenkins-watch.ts";

const WHO = "ops-ci watch";
/** How many jobs or stages one watch may wait for. */
const MAX_NAMES = 50;
const MAX_ETAG_CHARS = 500;
/** GitHub's own bound of a wait it asks for is far below this. */
const MAX_POLL_SECONDS = 86_400;

const isId = (value: unknown): value is number => isWhole(value, 1);
const isText = (value: unknown): value is string => isLine(value, MAX_LINE_CHARS);
const isService = (value: unknown): value is string => isLine(value, MAX_SERVICE_CHARS);
const oneOf =
    <T extends string>(...words: readonly T[]) =>
    (value: unknown): value is T =>
        (words as readonly unknown[]).includes(value);
const isNames = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length >= 1 && value.length <= MAX_NAMES && value.every(isText);
/** A Concourse build's number in its job: `20`, or `20.1` for a rerun. */
const isBuildName = (value: unknown): value is string =>
    typeof value === "string" && /^[0-9]{1,10}(?:\.[0-9]{1,5})?$/.test(value);
/** A time as GitHub writes one, which is compared with GitHub's as text. */
const isStamp = (value: unknown): value is string =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));

const ID = "a whole number of at least 1";
const TEXT = `one line of 1 to ${MAX_LINE_CHARS} characters`;
const COMMIT = "the full id of a commit";
const REF = `a branch or tag name of at most ${MAX_REF_CHARS} characters`;
const NAMES = `a list of 1 to ${MAX_NAMES} names`;
const TIME = "a time in milliseconds that is not in the future";

/** The object's own given fields: an undefined one would be a key that JSON does not keep. */
function given<T extends object>(fields: T): T {
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

/** The finish line, an object of its own with a `kind` and what that kind takes. */
function finishOf<T>(spec: Saved, read: (finish: Saved) => T): T {
    const finish = saved(`${WHO}: finish`, spec.need("finish", isObject, "an object with a kind"));
    const found = read(finish);
    finish.rest();
    return found;
}

function githubFinish(finish: Saved): Finish {
    const kinds = oneOf("required", "check", "run", "pr", "comment", "tag", "release");
    const kind = finish.need("kind", kinds, "a finish line of GitHub Actions");
    switch (kind) {
        case "required":
        case "run":
            return { kind };
        case "check":
            return { kind, name: finish.need("name", isText, TEXT) };
        case "pr":
            return { kind, state: finish.need("state", oneOf("approved", "merged"), "approved or merged") };
        case "comment":
            return given({
                kind,
                pattern: finish.need("pattern", isText, TEXT),
                bot: finish.may("bot", isText, TEXT),
                since: finish.need("since", isStamp, "a time such as 2026-10-30T10:00:00Z"),
            }) as Finish;
        case "tag":
        case "release":
            return { kind, pattern: finish.need("pattern", isText, TEXT) };
    }
}

function githubSpec(spec: Saved): GithubSpec {
    const found: GithubSpec = given({
        system: "github-actions",
        service: spec.need("service", isService, "a service name"),
        pr: spec.may("pr", isId, ID),
        branch: spec.may("branch", isRefname, REF),
        sha: spec.may("sha", isFullSha, COMMIT),
        runId: spec.may("runId", isId, ID),
        finish: finishOf(spec, githubFinish),
    });
    const { kind } = found.finish;
    if (kind === "run" && found.runId === undefined) spec.fail("runId is required to watch a run");
    if ((kind === "pr" || kind === "comment") && found.pr === undefined) {
        spec.fail("pr is required to watch a pull request");
    }
    const placed = found.pr ?? found.branch ?? found.sha;
    if ((kind === "required" || kind === "check") && placed === undefined) {
        spec.fail("one of pr, branch and sha is required to watch checks");
    }
    return found;
}

function gitlabSpec(spec: Saved, now: number): GitlabSpec {
    const found: GitlabSpec = given({
        system: "gitlab",
        service: spec.need("service", isService, "a service name"),
        environment: spec.may("environment", isEnvironmentName, "an environment name"),
        ref: spec.may("ref", isRefname, REF),
        sha: spec.may("sha", isFullSha, COMMIT),
        pipelineId: spec.may("pipelineId", isId, ID),
        finish: finishOf(spec, (finish): GitlabFinish => {
            const kind = finish.need("kind", oneOf("pipeline", "jobs"), "pipeline or jobs");
            return kind === "pipeline" ? { kind } : { kind, names: finish.need("names", isNames, NAMES) };
        }),
        since: spec.need("since", isPast(now), TIME),
    });
    if ((found.ref ?? found.sha ?? found.pipelineId) === undefined) {
        spec.fail("one of ref, sha and pipelineId is required");
    }
    return found;
}

function jenkinsSpec(spec: Saved, now: number): JenkinsSpec {
    return given({
        system: "jenkins",
        service: spec.need("service", isService, "a service name"),
        environment: spec.may("environment", isEnvironmentName, "an environment name"),
        build: spec.may("build", isId, ID),
        sha: spec.may("sha", isFullSha, COMMIT),
        finish: finishOf(spec, (finish): JenkinsFinish => {
            const kind = finish.need("kind", oneOf("build", "stages"), "build or stages");
            return kind === "build" ? { kind } : { kind, names: finish.need("names", isNames, NAMES) };
        }),
        since: spec.need("since", isPast(now), TIME),
    });
}

function concourseSpec(spec: Saved): ConcourseSpec {
    return given({
        system: "concourse",
        service: spec.need("service", isService, "a service name"),
        environment: spec.may("environment", isEnvironmentName, "an environment name"),
        build: spec.may("build", isBuildName, "a build number such as 20"),
        after: spec.may("after", isCount, "a whole number"),
        sha: spec.may("sha", isFullSha, COMMIT),
        finish: finishOf(spec, (finish) => ({ kind: finish.need("kind", oneOf("build"), "build") })),
    });
}

/** The spec of an `ops-ci` watch, with every value checked. Throws for one with anything wrong, or anything more. */
export function parseCiSpec(raw: unknown, now: number): GithubSpec | GitlabSpec | JenkinsSpec | ConcourseSpec {
    const spec = saved(WHO, raw);
    const systems = oneOf("github-actions", "gitlab", "jenkins", "concourse");
    const system = spec.need("system", systems, "a CI system Jig knows");
    const read = { "github-actions": githubSpec, gitlab: gitlabSpec, jenkins: jenkinsSpec, concourse: concourseSpec };
    const found = read[system](spec, now);
    spec.rest();
    return found;
}

const isNameList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((name) => typeof name === "string");
/** A tag of an answer goes back to GitHub in a header. */
const isAnswer = (value: unknown): boolean =>
    isObject(value) &&
    Object.hasOwn(value, "value") &&
    (value.etag === undefined || isLine(value.etag, MAX_ETAG_CHARS));
const isAnswers = (value: unknown): value is GithubState["answers"] =>
    isObject(value) && Object.values(value).every(isAnswer);

/** What each field of a saved state must be. `found` and `after` are part of an address. */
const STATE_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
    polls: isCount,
    found: isId,
    after: isCount,
    answers: isAnswers,
    pollSeconds: (value) => typeof value === "number" && value > 0 && value <= MAX_POLL_SECONDS,
    required: isNameList,
    known: isNameList,
};

/** The state of an `ops-ci` watch, or undefined when it is not one this kind saved: the watch then starts over. */
export function parseCiState(raw: unknown): GithubState | ConcourseState | undefined {
    if (!isObject(raw) || !Object.hasOwn(raw, "polls")) return undefined;
    const fine = Object.entries(raw).every(
        ([name, value]) => Object.hasOwn(STATE_FIELDS, name) && STATE_FIELDS[name]?.(value) === true,
    );
    return fine ? (raw as unknown as GithubState | ConcourseState) : undefined;
}
