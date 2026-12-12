// The workbench's "Test connection" for Jira: one read that shows the site is reached and the sign-in is accepted. It asks
// who is signed in (`GET /myself`); a site that has no such endpoint is asked for its version instead. It only reads, with
// the same sign-in and the same request function as a call of the tool, and holds no credential itself.
import type { ConnectorProbe, ConnectorProbeResult, JigApi } from "@clawdbuilder/jig-protocol";
import { requireSettings } from "./config.ts";
import { createHttp, JiraError } from "./http.ts";
import type { Http } from "./http.ts";
import { errorMessage, obj, str, userOf } from "./values.ts";

/** The person told that Jira turned the sign-in down, with what Jira said as the detail. */
function notAccepted(error: JiraError): ConnectorProbeResult {
    return {
        ok: false,
        summary: `Jira answered but did not accept the sign-in (${error.status}).`,
        detail: error.message,
    };
}

/** Any other failure, in the connector's own words: what was not sent, what got no answer, what Jira said. */
const failure = (error: unknown): ConnectorProbeResult => ({ ok: false, summary: errorMessage(error) });

/** For a site with no `/myself`: it still shows the site is reached and the sign-in works. */
async function version(http: Http): Promise<ConnectorProbeResult> {
    try {
        const answer = obj(await http.request({ method: "GET", path: "/serverInfo" }));
        const found = str(answer.version);
        const reached = found === "" ? "Reached Jira." : `Reached Jira ${found}.`;
        return { ok: true, summary: `${reached} This site does not say who is signed in.` };
    } catch (error) {
        return error instanceof JiraError && (error.status === 401 || error.status === 403)
            ? notAccepted(error)
            : failure(error);
    }
}

export function createJiraProbe(): ConnectorProbe {
    return {
        tool: "jira",
        environment: (_target, jig: JigApi) => requireSettings(jig).environment,
        async run(_target, jig, signal) {
            const http = createHttp(requireSettings(jig), jig, signal);
            try {
                const user = userOf(await http.request({ method: "GET", path: "/myself" }));
                const name = user.displayName;
                return { ok: true, summary: name === "" ? "Signed in." : `Signed in as ${name}` };
            } catch (error) {
                if (!(error instanceof JiraError)) return failure(error);
                if (error.status === 401 || error.status === 403) return notAccepted(error);
                return error.status === 404 ? version(http) : failure(error);
            }
        },
    };
}
