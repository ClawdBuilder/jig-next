// The health check inside a pod: a GET on the path the catalog gives, made from one of the service's Ready pods with
// curl, on the port the catalog names. The pod must have curl; the tool adds nothing to the pod.
//
// The request is fixed. The container, the port and the path are the catalog's, checked when the catalog was read, and
// the address is one argument of curl's command line, which no shell reads. The model gives no path, method, header or
// body, so there is nothing to put on curl's standard input and nothing to hide from kubectl's. curl is told to ignore
// the `.curlrc` of the image (`-q`, which only works as its first argument), to speak plain http only, to follow no
// redirect and to stop at 4 KiB, so that nothing in the pod can widen what the check does or how much it reads.
//
// This runs a command in a pod, so it runs only where Jig says the environment is local or test: the runtime tool refuses
// it anywhere else and asks before it runs (see ../tool.ts). What the pod answers is outside text, shown in a frame.
import type { RunResult } from "@clawdbuilder/jig-protocol";
import { BODY_BUDGET, frame, outsideName } from "../../framing.ts";
import { clean, shortList } from "../../values.ts";
import type { Outcome } from "../../values.ts";
import { excerpt, explain } from "./failure.ts";
import { cutMark, runKubectl, wasCut } from "./kubectl.ts";
import type { Kube, Limits } from "./kubectl.ts";
import { firstReady, listPods } from "./pods.ts";
import type { Pod } from "./pods.ts";

/** How long curl waits for the answer, inside the pod. */
const CURL_TIMEOUT_SEC = 20;
/** The most curl reads of a reply (`--max-filesize`): the same as what is shown. */
const MAX_REPLY_BYTES = BODY_BUDGET.bytes;
/** curl's exit code for a reply larger than `--max-filesize`. */
const TOO_LARGE = 63;

/**
 * kubectl gets a little longer than curl, so that curl's own timeout is the one that speaks. curl stops at 4 KiB; the
 * cap on what kubectl hands back is a net for a curl that does not, and is far above what is shown.
 */
export const API: Limits = {
    timeoutMs: (CURL_TIMEOUT_SEC + 15) * 1000,
    requestSec: CURL_TIMEOUT_SEC + 10,
    maxBytes: 64 * 1024,
};

/** curl prints this after the body (`-w`), so the status can be told from a body that happens to end like a status. */
const STATUS_MARK = "\n__status:";

/**
 * The command that runs in the pod. `\n` is curl's own escape, not a shell's: nothing here goes through a shell. `-q`
 * comes first, because curl reads a config file unless its first argument says not to.
 */
export function curlArgs(url: string): string[] {
    return [
        "curl",
        "-q",
        "-sS",
        "-m",
        String(CURL_TIMEOUT_SEC),
        "--max-filesize",
        String(MAX_REPLY_BYTES),
        "--proto",
        "=http",
        "--max-redirs",
        "0",
        "-X",
        "GET",
        "-w",
        `\\n__status:%{http_code}`,
        url,
    ];
}

// What kubectl says when the container has no curl, or curl itself failed (kubectl then ends with curl's exit code).
const NO_CURL = /executable file not found|curl: (?:command )?not found|exec: "curl"/i;
const CURL_FAILED = /curl: \((\d+)\)|command terminated with exit code (\d+)/;

/** curl's own exit code when kubectl passed it on, else the code kubectl ended with. */
function exitOf(stderr: string, code: number): number {
    const match = CURL_FAILED.exec(stderr);
    return match === null ? code : Number(match[1] ?? match[2]);
}

/** What a curl exit code means, as one clause, with what curl printed under it when it is not one of the known ones. */
function curlProblem(stderr: string, code: number, pod: string, port: number, tag: string | undefined): string {
    const exit = exitOf(stderr, code);
    switch (exit) {
        case 7:
            return (
                `nothing accepted the connection on localhost:${port} inside ${pod}: ` +
                "the service may be starting, or listen on another port"
            );
        case 28:
            return `the request timed out after ${CURL_TIMEOUT_SEC} s inside ${pod}`;
        case 18:
        case 52:
        case 55:
        case 56:
            return `the connection inside ${pod} closed before the answer was complete`;
        case TOO_LARGE:
            return `the reply inside ${pod} is larger than ${MAX_REPLY_BYTES} bytes, and its status could not be read`;
        default: {
            const printed = excerpt(stderr, "curl", tag);
            return `curl failed inside ${pod} (exit ${exit})${printed === "" ? ": no error text" : `\n${printed}`}`;
        }
    }
}

/** The status curl printed after the body, and the body. Undefined when the end of the reply is not there. */
function split(stdout: string): { status: number; body: string } | undefined {
    const at = stdout.lastIndexOf(STATUS_MARK);
    const tail = at < 0 ? "" : stdout.slice(at + STATUS_MARK.length).trim();
    if (!/^[1-5]\d\d$/.test(tail)) return undefined;
    return { status: Number(tail), body: stdout.slice(0, at) };
}

/** The pod the check runs in: the first Ready one, with the container the catalog names. */
async function podToCall(kube: Kube, container: string): Promise<Pod> {
    const { target } = kube;
    const pod = firstReady(await listPods(kube));
    if (pod === undefined) {
        throw new Error(
            `${target.service} has no ready pod in ${target.environment} to call: ` +
                "run pods, and try again when one is ready",
        );
    }
    if (!pod.containers.some((one) => one.name === container)) {
        const have = shortList(
            pod.containers.map((one) => outsideName(one.name)),
            120,
        );
        throw new Error(
            `${outsideName(pod.name)} has no container ${container} (it has ${have}): ` +
                'fix "container" in the ops catalog of jig.json (runtime.kubernetes)',
        );
    }
    return pod;
}

/** What the model reads of a pod's reply: the status line, the body in a frame, and a note when it was cut. */
function shownReply(where: string, status: string, body: string, cut: boolean, tag: string | undefined): string {
    const text = clean(body);
    const lines = [`${where} -> ${status}`];
    const options = tag === undefined ? {} : { tag };
    lines.push(
        text === ""
            ? "(empty body)"
            : frame(text, "health reply", "the reply of the service to the check", BODY_BUDGET, options),
    );
    if (cut) lines.push(`[the body goes on; only the first ${BODY_BUDGET.bytes} bytes are shown]`);
    return lines.join("\n");
}

/** The error for a command that failed. */
function failure(result: RunResult, pod: string, kube: Kube, port: number): Error {
    const { stderr, code } = result;
    if (NO_CURL.test(stderr)) {
        const container = kube.target.container;
        return new Error(`${pod} has no curl in container ${container}: the health check inside a pod needs curl`);
    }
    // curl's own failure comes back through kubectl; anything else is kubectl's (sign-in, network) and reads as such.
    if (CURL_FAILED.test(stderr)) return new Error(curlProblem(stderr, code, pod, port, kube.tag));
    return explain(stderr, code, `curl inside ${pod}`, kube.target, "read", kube.tag);
}

export async function inPodHealth(kube: Kube): Promise<Outcome> {
    const { target } = kube;
    const { container, port, healthPath } = target;
    if (container === undefined || port === undefined || healthPath === undefined) {
        throw new Error(`${target.service} in ${target.environment} has no health check inside a pod in the catalog`);
    }
    const pod = await podToCall(kube, container);
    const name = outsideName(pod.name);

    const url = `http://localhost:${port}${healthPath}`;
    const result = await runKubectl(kube, "exec", [pod.name, "-c", container, "--", ...curlArgs(url)], API);
    // A reply that curl stopped at its size limit still has its status: it is a result, with its body cut.
    const oversize =
        result.code !== 0 && exitOf(result.stderr, result.code) === TOO_LARGE && split(result.stdout) !== undefined;
    if (result.code !== 0 && !oversize) throw failure(result, name, kube, port);

    const where = `GET ${healthPath} on ${name}:${port}`;
    // A reply longer than the limit was cut, and a cut reply has lost the end where the status is. A status found
    // inside it could be part of the body, so none is looked for.
    if (wasCut(result.stdout, API.maxBytes)) {
        const body = result.stdout.slice(0, result.stdout.length - cutMark(API.maxBytes).length);
        const status = `the reply is larger than ${API.maxBytes / 1024} KiB and was cut; its HTTP status was not read`;
        return {
            text: shownReply(where, status, body, true, kube.tag),
            facts: { cut: true },
            details: { pod: pod.name, cut: true },
        };
    }
    const reply = split(result.stdout);
    if (reply === undefined) throw new Error(`The reply from ${name} had no HTTP status: report it to the user`);
    return {
        text: shownReply(where, `HTTP ${reply.status}`, reply.body, oversize, kube.tag),
        facts: { status: reply.status, ...(oversize ? { cut: true } : {}) },
        details: { pod: pod.name, status: reply.status, bytes: Buffer.byteLength(reply.body) },
    };
}
