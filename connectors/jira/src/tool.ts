// The `jira` tool: how a call is classified, previewed and run. `preview` and `execute` check the call the same way and
// build the same plan, so what the person approved is what is sent.
//
// Jig is reached only through what is handed in: `call.jig` in `execute`, and for `classify` and `preview`, which get no
// API of their own, the one the connector was registered with.
import type { CallClass, EngineTool, JigApi, Preview, ToolResult } from "@clawdbuilder/jig-protocol";
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Env, Session } from "./api.ts";
import { classifyCall } from "./classify.ts";
import { currentSettings, requireSettings } from "./config.ts";
import { createHttp, transportFacts } from "./http.ts";
import { ACTIONS, parseCall } from "./params.ts";
import type { Call, ParseOptions } from "./params.ts";
import { fingerprintOf } from "./plan.ts";
import { buildPlan } from "./plans.ts";
import { runRead } from "./reads.ts";
import { JIRA_DESCRIPTION, jiraInput } from "./schema.ts";
import type { JiraSettings } from "./settings.ts";
import { previewOf } from "./shown.ts";
import { runWrite } from "./writes.ts";

type Input = Readonly<Record<string, unknown>>;

function describeCall(call: Call): string {
    const target = "key" in call ? ` ${call.key}` : "";
    return `jira ${call.action}${target}`;
}

/** How a call is read: with the person's project keys, so that a search may leave the JQL out. */
function parsing(jig: JigApi): ParseOptions {
    return { projects: currentSettings(jig)?.projects ?? [] };
}

/** `registered` gives the Jig API the connector was registered with. */
export function createJiraTool(registered: () => JigApi): EngineTool {
    // What has been learned about each Jira this connector has reached: which search endpoint it has, its field list.
    // Another address or sign-in in jig.json starts again. Settings themselves are read on every call.
    const sessions = new Map<string, Session>();

    function envFor(jig: JigApi, settings: JiraSettings, signal: AbortSignal): Env {
        const id = JSON.stringify([settings.site, settings.auth]);
        const session = sessions.get(id) ?? {};
        sessions.set(id, session);
        return { settings, session, http: createHttp(settings, jig, signal), signal };
    }

    return {
        tool: "jira",
        plugin: "jira",
        label: "Jira",
        description: JIRA_DESCRIPTION,
        promptSnippet: "read, search and change Jira issues: comments, transitions, fields, new issues",
        input: jiraInput(),
        // One call at a time and in order: a comment must be on the issue before the transition that follows it.
        sequential: true,
        classify(input: Input): CallClass | undefined {
            return classifyCall(input, currentSettings(registered()));
        },
        async preview(input: Input, signal: AbortSignal): Promise<Preview> {
            try {
                const jig = registered();
                const call = parseCall(input, parsing(jig));
                if (ACTIONS[call.action].kind === "read") return { summary: describeCall(call) };
                const plan = await buildPlan(envFor(jig, requireSettings(jig), signal), call, true);
                return { ...previewOf(plan.shown), fingerprint: fingerprintOf(plan) };
            } catch (error) {
                // Jig takes any TypeError from a preview to mean that the input is invalid, and blocks the call without
                // asking. Only an InputError may say so: a TypeError from a bug here is an ordinary failure, which shows
                // as "preview unavailable" and leaves the decision to the person.
                if (error instanceof TypeError && !(error instanceof InputError)) {
                    throw new Error(`internal error: ${error.message}`);
                }
                throw error;
            }
        },
        async execute(input, context): Promise<ToolResult> {
            const { jig, signal } = context;
            const call = parseCall(input, parsing(jig));
            const env = envFor(jig, requireSettings(jig), signal);
            const { action } = call;
            try {
                if (ACTIONS[action].kind === "read") {
                    const read = await runRead(env, call);
                    return { ...read, data: { action } };
                }
                const written = await runWrite(env, call, context);
                const key = written.key === undefined ? {} : { key: written.key };
                const facts = written.key === undefined ? {} : { facts: { issue: written.key } };
                return { text: written.text, data: { action, ...key }, ...facts };
            } catch (error) {
                const facts = transportFacts(error);
                if (Object.keys(facts).length > 0) jig.addFacts(context.callId, facts);
                throw error;
            }
        },
    };
}
