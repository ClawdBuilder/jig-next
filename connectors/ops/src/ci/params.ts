// The parameters of the `ci` tool, and the checks that turn them into a Call. Everything that reaches `gh` or the
// network has passed through parseCall: the service is the catalog's, which names the repository, the project or the
// job, and every other value has a known shape and size. parseCall does no I/O.
//
// What a call may carry depends on the action and on the CI system of the service, so the rows of the adapter's table
// are the check: a parameter the action does not take is refused, and so is an action the system does not have. A name
// that is no parameter at all is refused whatever its value, and so is every value that breaks a bound of the schema,
// since Jig's engine does not check a call against it.
import type { Catalog } from "../catalog.ts";
import { notSetUp } from "../catalog.ts";
import { stringEnum, Type } from "../schema.ts";
import { InputError, shortList } from "../values.ts";
import { CI_ACTIONS, rowOf, usage, WATCH_UNTIL } from "./adapter.ts";
import type { ActionRow, CiAction, CiSystemInfo, Params } from "./adapter.ts";
import { SYSTEMS } from "./adapters.ts";
import { checkedValue, environmentName, fail, serviceName } from "./check.ts";
import type { CiService } from "./services.ts";
import { findCiService } from "./services.ts";
import { MAX_WATCH_MINUTES } from "./settings.ts";
import { DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS } from "./wait.ts";
import { checkUntil, checkWatchCall } from "./watch-call.ts";
import { MAX_PARAMETERS } from "./trigger.ts";
import { DEFAULT_LIMIT, DEFAULT_TAIL, MAX_LIMIT, MAX_TAIL } from "./check.ts";

export { DEFAULT_LIMIT, DEFAULT_TAIL, MAX_LIMIT, MAX_PARAMETERS, MAX_TAIL };

export const parameters = Type.Object(
    {
        action: stringEnum(CI_ACTIONS, {
            description: "What to do: services status watch runs run log rerun trigger",
        }),
        service: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 100,
                description: "Catalog service with ci; not for services.",
            }),
        ),
        environment: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 40,
                description: "Environment whose CI job; default service ci.",
            }),
        ),
        number: Type.Optional(Type.Integer({ minimum: 1, description: "A pull request number (GitHub Actions)." })),
        branch: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 200,
                description: "Branch; default default branch.",
            }),
        ),
        sha: Type.Optional(
            Type.String({
                minLength: 4,
                maxLength: 64,
                description: "A commit. GitLab and watch need all 40 characters.",
            }),
        ),
        run_id: Type.Optional(
            Type.Integer({
                minimum: 1,
                description: "Run/pipeline/build number from runs.",
            }),
        ),
        required_only: Type.Optional(Type.Boolean({ description: "status: only the required checks or jobs." })),
        waitFor: Type.Optional(
            stringEnum(["finished"], {
                description: "status: wait until the run, pipeline or build has finished.",
            }),
        ),
        timeoutSec: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_WAIT_SECONDS,
                description: `status with waitFor: the longest wait in seconds (default ${DEFAULT_WAIT_SECONDS}); the status is read at most every 15 s.`,
            }),
        ),
        until: Type.Optional(
            stringEnum(WATCH_UNTIL, {
                description:
                    "watch: what ends it (default finished). check: one check, job or stage, named in check. " +
                    "merged, approved: the pull request in number (GitHub Actions).",
            }),
        ),
        check: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 200,
                description: "watch with until check: the exact name of the check, job or stage.",
            }),
        ),
        timeoutMinutes: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_WATCH_MINUTES,
                description: "watch: when it gives up (default ops.watch.timeoutMinutes, 60).",
            }),
        ),
        stallMinutes: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_WATCH_MINUTES,
                description: "watch: when it is noted as still waiting (default ops.watch.stallMinutes, 30).",
            }),
        ),
        state: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 30,
                description: "runs: queued/in_progress/completed/success/failure.",
            }),
        ),
        limit: Type.Optional(
            Type.Integer({ minimum: 1, maximum: MAX_LIMIT, description: `runs: how many (default ${DEFAULT_LIMIT}).` }),
        ),
        job: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 200,
                description: "log: job name/id. Default: first failed.",
            }),
        ),
        tail: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_TAIL,
                description: `log: how many lines from the end (default ${DEFAULT_TAIL}).`,
            }),
        ),
        grep: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 200,
                description: "log: only lines that contain this text, whatever its case. Not a regex.",
            }),
        ),
        failed_only: Type.Optional(
            Type.Boolean({ description: "rerun: only the failed jobs (default), or false for the whole run." }),
        ),
        ref: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: 200,
                description: "trigger: the branch or tag to run the pipeline on.",
            }),
        ),
        parameters: Type.Optional(
            Type.Object(
                {},
                {
                    additionalProperties: Type.String({ maxLength: 500 }),
                    description:
                        `trigger: variables/build parameters, name to value (max ${MAX_PARAMETERS}). ` +
                        "Only the names the catalog lists for the service, each matching its pattern.",
                },
            ),
        ),
    },
    { additionalProperties: false },
);

/** One call, checked: what the tool will do, in a typed form. */
export interface Call {
    action: CiAction;
    service: CiService;
    info: CiSystemInfo;
    params: Params;
}

/** The names the schema has: any other name in a call is not a parameter. */
const KNOWN = new Set(Object.keys((parameters as { properties: Record<string, unknown> }).properties));

function present(value: unknown): boolean {
    return value !== undefined && value !== null;
}

function checkAction(value: unknown): CiAction {
    const USAGE = `Usage: ci {action, service?, ...} with action ${shortList(CI_ACTIONS)}`;
    if (!present(value)) throw new InputError(`ci needs action: ${CI_ACTIONS.join(", ")}. ${USAGE}`);
    if (typeof value === "string" && (CI_ACTIONS as readonly string[]).includes(value)) return value as CiAction;
    const got = typeof value === "string" ? JSON.stringify(value.slice(0, 30)) : typeof value;
    throw new InputError(`ci: action must be one of ${CI_ACTIONS.join(", ")} (got ${got}). ${USAGE}`);
}

/** What a call must name: the action and the service, then the row of the system for the action. */
function rowCheck(
    action: CiAction,
    service: CiService,
    info: CiSystemInfo,
    input: Readonly<Record<string, unknown>>,
): Params {
    const row: ActionRow = rowOf(info, service.name, action);
    const takes = [...(row.required ?? []), ...(row.optional ?? [])];
    const extra = Object.keys(input).filter(
        (name) =>
            present(input[name]) &&
            name !== "action" &&
            name !== "service" &&
            name !== "environment" &&
            !takes.includes(name),
    );
    if (extra.length > 0) {
        throw new InputError(
            `ci ${action}: ${info.label} (${service.name}) does not take ${extra.join(", ")}. ${usage(action, row)}`,
        );
    }
    const missing = (row.required ?? []).filter((name) => !present(input[name]));
    if (missing.length > 0) throw new InputError(`ci ${action} needs ${missing.join(", ")}. ${usage(action, row)}`);
    const found: Record<string, unknown> = {};
    for (const name of takes) if (present(input[name])) found[name] = checkedValue(action, name, input[name], service);
    if (found.timeoutSec !== undefined && found.waitFor === undefined) {
        fail(action, "timeoutSec is the longest wait, so it needs waitFor");
    }
    return found as Params;
}

/** A name in the call that the tool has no parameter for, refused whatever its value. */
function refuseUnknown(action: CiAction, input: Readonly<Record<string, unknown>>): void {
    const unknown = Object.keys(input).filter((name) => !KNOWN.has(name));
    if (unknown.length === 0) return;
    const names = unknown.slice(0, 5).map((name) => JSON.stringify(name.slice(0, 30)));
    throw new InputError(
        `ci ${action}: ${names.join(", ")} is not a parameter of ci. The parameters are: ${[...KNOWN].join(", ")}`,
    );
}

/**
 * Checks a call and returns it in a typed form. Every problem is an InputError, a `TypeError` that says what to change,
 * with the usage line when the shape is wrong, so the model can correct the call at once.
 */
export function parseCall(input: Readonly<Record<string, unknown>>, catalog: Catalog | undefined): Call {
    if (catalog === undefined) throw notSetUp();
    const action = checkAction(input.action);
    if (action === "services") {
        const extra = Object.keys(input).filter((key) => key !== "action" && key !== "service");
        if (extra.length > 0)
            throw new InputError(`ci services does not use ${extra.join(", ")}. Usage: ci services {action}`);
        return { action, service: undefined as never, info: undefined as never, params: {} };
    }
    refuseUnknown(action, input);
    if (!present(input.service)) {
        const withCi = [...catalog.services.values()].filter((service) => service.ci !== undefined);
        const known = shortList(withCi.map((service) => `${service.name} (${service.ci?.system})`));
        throw new InputError(
            `ci ${action} needs service. Services with a ci entry: ${known === "" ? "none have one" : known}`,
        );
    }
    const service = findCiService(
        catalog,
        "ci",
        serviceName(action, input.service),
        present(input.environment) ? environmentName(action, input.environment) : undefined,
    );
    const info = SYSTEMS[service.ci.system];
    if (action !== "watch") return { action, service, info, params: rowCheck(action, service, info, input) };
    checkUntil(info, service.name, input.until);
    const params = rowCheck(action, service, info, input);
    return { action, service, info, params: checkWatchCall({ service, info, params }, catalog.watch) };
}
