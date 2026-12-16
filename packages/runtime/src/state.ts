// What one runtime holds. Nothing here is shared between two runtimes, and nothing is kept on `globalThis`.
import type { LoadedPolicyConfig, Redactor } from "@clawdbuilder/jig-policy";
import type {
    CallOriginName,
    Facts,
    JigApi,
    Preview,
    SandboxProvider,
    ToolDeclaration,
    WatchBackend,
} from "@clawdbuilder/jig-protocol";
import type { ExecContext } from "./exec-resolve.ts";
import type { Gates } from "./gates.ts";
import type { Masker } from "./mask/index.ts";
import type { PolicyStore } from "./policy-store.ts";
import type { Secrets } from "./secrets.ts";
import type { SignIn } from "./signin.ts";
import type { Transports } from "./transports.ts";
import type { Tunnels } from "./tunnels.ts";
import type { WatchKinds } from "./watches.ts";

/** What is known about a call while it is open. */
export interface OpenCall {
    approvedPreview?: Preview;
    facts: Record<string, Facts[string]>;
    refused: boolean;
    /** The tool the call runs, for the calls it may make in turn. */
    tool: string;
    /** The call's working folder, which a call it makes starts in. */
    cwd: string;
    /** Who made it. Set by the runtime from where the call came from, never from its input. */
    origin: CallOriginName;
    /** The open call that made this one, for a call made through `calls.run`. */
    parent?: string;
}

export interface RuntimeState {
    readonly env: NodeJS.ProcessEnv;
    readonly cwd: string;
    readonly home: string;
    readonly configDir: string;
    readonly stateDir: string;
    readonly sessionId: string;
    readonly agentName: string | undefined;
    readonly now: () => Date;
    readonly redactor: Redactor;
    /** Masks with today's key and every mask field the configuration has now. */
    readonly masker: Masker;
    readonly store: PolicyStore;
    readonly secrets: Secrets;
    readonly signIn: SignIn;
    readonly transports: Transports;
    readonly tunnels: Tunnels;
    readonly http: JigApi["http"];
    readonly gates: Gates;
    readonly exec: ExecContext;
    readonly declarations: Map<string, ToolDeclaration>;
    readonly calls: Map<string, OpenCall>;
    /** What "Allow for this session" was said to. */
    readonly sessionAllows: Set<string>;
    /** The kinds of watch the connectors registered. */
    readonly watchKinds: WatchKinds;
    /** Where watches are kept and polled, when the host has such a place. */
    readonly watchBackend: WatchBackend | undefined;
    sandbox: SandboxProvider | undefined;
    ticket: string | undefined;
    /** The connector that is registering now, for problem messages. */
    registering: string | undefined;
    /** Why the last record could not be written. */
    recordsProblem: string | undefined;
    config(): LoadedPolicyConfig;
}

/** Whether the sandbox is on. A provider that throws when asked counts as off. */
export function sandboxActive(sandbox: SandboxProvider | undefined): boolean {
    try {
        return sandbox?.active === true;
    } catch {
        return false;
    }
}
