// `logs`: the last lines of one pod's log. The pod is the one the call names or the first Ready one, and it must be a
// pod of the service: the selector decides which pods the tool can reach, so a pod name cannot lead to another
// service's logs.
import { frame, LOG_BUDGET, outsideName } from "../../framing.ts";
import { clean, linesOf, plural, shortList, shown } from "../../values.ts";
import type { Outcome } from "../../values.ts";
import type { Target } from "./config.ts";
import { cutMark, LOGS, readKubectl, wasCut } from "./kubectl.ts";
import type { Kube } from "./kubectl.ts";
import { firstReady, listPods, ownContainers } from "./pods.ts";
import type { Pod } from "./pods.ts";

const MIB = 1024 * 1024;

/** What the `logs` action was asked. */
export interface LogsAsk {
    pod: string | undefined;
    container: string | undefined;
    tail: number;
    sinceSeconds: number | undefined;
    previous: boolean;
    /** Only the lines that hold this text, ignoring case. Plain text, never a pattern. */
    grep: string | undefined;
}

/** The pod a call reads: the named one, which must belong to the service, or else the first Ready one. */
function choosePod(pods: readonly Pod[], given: string | undefined, target: Target): Pod {
    if (given !== undefined) {
        const found = pods.find((pod) => pod.name === given);
        if (found !== undefined) return found;
        const offer =
            pods.length === 0
                ? "it has no pods"
                : `use ${shortList(
                      pods.map((pod) => outsideName(pod.name)),
                      120,
                  )}`;
        throw new Error(
            `${given} is not a pod of ${target.service} in ${target.environment} (${offer}). Run pods to see them`,
        );
    }
    const ready = firstReady(pods);
    if (ready === undefined) {
        throw new Error(
            `${target.service} has no ready pod in ${target.environment} to read logs from: ` +
                "run pods, then pass pod (with previous: true for a crashed container)",
        );
    }
    return ready;
}

/**
 * The container to read. One the call names must be in the pod (an init container too). Otherwise the service's own
 * container, when it can be told from the sidecars; when it cannot, none is named and kubectl takes its default.
 */
function chooseContainer(pod: Pod, given: string | undefined, target: Target): string | undefined {
    if (given !== undefined) {
        const names = [...pod.containers.map((container) => container.name), ...pod.initContainers];
        if (!names.includes(given)) {
            const have = shortList(
                names.map((name) => outsideName(name)),
                120,
            );
            throw new Error(`${outsideName(pod.name)} has no container ${given} (it has ${have})`);
        }
        return given;
    }
    const own = ownContainers(pod.containers, target);
    return own.length < pod.containers.length || pod.containers.length === 1 ? own[0]?.name : undefined;
}

/** Who is read: the pod, and the container when one was chosen. When none was, a pod with several says so, so the model
 *  knows which names it can ask for. */
function whose(pod: Pod, container: string | undefined): string {
    const name = outsideName(pod.name);
    if (container !== undefined) return `${name} (container ${outsideName(container)})`;
    if (pod.containers.length <= 1) return name;
    return `${name} (kubectl chose the container; the pod has ${shortList(
        pod.containers.map((c) => outsideName(c.name)),
        80,
    )})`;
}

/** The lines that hold `text`, ignoring case. A plain search, so that nothing the model writes can run for long. */
export function holding(lines: readonly string[], text: string): string[] {
    const needle = text.toLowerCase();
    return lines.filter((line) => line.toLowerCase().includes(needle));
}

/** How the window of a read is said: how far back it goes, and whether a search was made. */
function windowOf(call: LogsAsk): string {
    return [
        `tail ${call.tail}`,
        ...(call.sinceSeconds === undefined ? [] : [`last ${call.sinceSeconds} s`]),
        ...(call.previous ? ["previous run"] : []),
        ...(call.grep === undefined ? [] : ["search ignores case"]),
    ].join(", ");
}

export async function logsAction(kube: Kube, call: LogsAsk): Promise<Outcome> {
    const pod = choosePod(await listPods(kube), call.pod, kube.target);
    const container = chooseContainer(pod, call.container, kube.target);
    const args = [
        pod.name,
        ...(container === undefined ? [] : ["-c", container]),
        `--tail=${call.tail}`,
        ...(call.sinceSeconds === undefined ? [] : [`--since=${call.sinceSeconds}s`]),
        ...(call.previous ? ["--previous"] : []),
    ];
    const stdout = await readKubectl(kube, "logs", args, LOGS);

    // A log longer than the limit was cut by jig-core, which marks the cut. The mark is not a line of the log.
    const cut = wasCut(stdout, LOGS.maxBytes);
    const read = linesOf(clean(cut ? stdout.slice(0, stdout.length - cutMark(LOGS.maxBytes).length) : stdout));
    const lines = call.grep === undefined ? read : holding(read, call.grep);

    const found =
        call.grep === undefined
            ? plural(read.length, "line")
            : `${lines.length} of ${plural(read.length, "line")} hold ${shown(call.grep, 60)}`;
    const cutNote = cut ? `, cut at ${LOGS.maxBytes / MIB} MiB` : "";
    const head = `${whose(pod, container)}: ${found} (${windowOf(call)})${cutNote}`;
    // What the application wrote is outside text: it is shown in a frame, and when it is long the end of it is kept.
    const options = { keep: "tail" as const, ...(kube.tag === undefined ? {} : { tag: kube.tag }) };
    const whoseLog = "the log of the container, written by the service and read from the cluster";
    const body =
        lines.length === 0 ? "(no lines)" : frame(lines.join("\n"), "runtime log", whoseLog, LOG_BUDGET, options);
    const matched: Record<string, number> = call.grep === undefined ? {} : { matched: lines.length };
    return {
        text: `${head}\n${body}`,
        facts: { lines: read.length, previous: call.previous, cut, ...matched },
        details: {
            pod: pod.name,
            ...(container === undefined ? {} : { container }),
            lines: read.length,
            cut,
            ...matched,
        },
    };
}
