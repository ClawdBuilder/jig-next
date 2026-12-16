// jig-core's run-time API as types: what a plugin, or a connector's `register`, calls.
import type {
    HttpRequest,
    HttpResponse,
    OpenedTunnel,
    RunOptions,
    RunResult,
    SignInRequest,
    SignInService,
    Transport,
    TransportRequest,
    TransportResponse,
    TunnelProvider,
} from "./network.ts";
import type { OnboardingEntry, OnboardingMethod, OnboardingSetup } from "./onboarding.ts";
import type {
    ClassifyRule,
    Decision,
    EnvironmentConfig,
    EnvironmentInfo,
    EnvironmentKind,
    EnvironmentName,
    Facts,
    Gate,
    Preview,
    ProtectedPathInfo,
    Rule,
    ToolDeclaration,
} from "./policy.ts";
import type { ErrorKind, Outcome } from "./records.ts";
import type { SandboxProvider, SandboxRunOptions, SandboxRunResult } from "./sandbox.ts";
import type { StartWatch, WatchFilter, WatchInfo, WatchKind } from "./watch.ts";

/** Another tool's call, which a running tool asks Jig to make (`calls.run`). */
export interface NestedCall {
    /** A tool Jig hosts, such as `jira`. */
    tool: string;
    /** Its input, as an agent would give it. */
    input: Record<string, unknown>;
}

/** How a call made through `calls.run` ended: what the runtime's own result says, cleaned the same way. A call that was
 *  refused or declined is a result with `isError`, not a rejection. */
export interface NestedCallResult {
    /** What the model would read: redacted, masked where needed and capped. */
    text: string;
    data?: unknown;
    isError: boolean;
    decision: Decision;
    outcome: Outcome;
    errorKind?: ErrorKind;
}

/** jig-core's run-time API, reached through `jig()` in jig-core's `client.ts`. */
export interface JigApi {
    readonly version: 1;

    /** Jig's state folder, where a connector that keeps state of its own (a workflow's) writes it. Jig guards what it
     *  writes there from the agent's file tools. Always present in a Jig runtime; optional here only so that a test's
     *  stand-in need not have it. */
    readonly stateDir?: string;
    /** The folder of `jig.json`, where a relative path in a section starts. Optional like `stateDir`. */
    readonly configDir?: string;
    /** The home folder the runtime was given, where `~/` in a section points. Optional like `stateDir`. */
    readonly home?: string;

    /** Declares how a tool's calls are classified. Declaring the same tool again replaces it. */
    declareTool(declaration: ToolDeclaration): void;

    /** The tools plugins have declared, and the plugin that declared each. Lets a plugin follow the tools to the plugin they belong to,
     *  such as a role that sees a plugin's skills only when it has one of the plugin's tools. A copy: changing it changes nothing.
     *  Always present in `jig-core`; optional here only so that a test's stand-in for `jig-core` need not have it. */
    readonly tools?: {
        declared(): ReadonlyArray<{ readonly tool: string; readonly plugin: string }>;
    };

    /** Records an event that is not a tool call, in the call shape jig-lens counts. It holds no text. */
    readonly records?: {
        /** One recall message: the caller supplies the names (tool, action, plugin), the ticket, and the counts. */
        recall(input: {
            tool: string;
            action: string;
            plugin: string;
            ticket?: string;
            entries: number;
            queries?: number;
        }): void;
    };

    /** The preview the user approved for this call, or undefined when the call did not ask. */
    approvedPreview(toolCallId: string): Preview | undefined;

    /** Marks a call whose tool refused by its own rules; the record says blocked/refused. */
    markRefused?(toolCallId: string): void;

    /** Takes the refusal mark for a call, so it is counted once and does not leak. */
    takeRefused?(toolCallId: string): boolean;

    /** Adds facts to this call's record. */
    addFacts(toolCallId: string, facts: Facts): void;

    /** The ticket the session works on, set by jig-workflow. Records carry it. */
    setTicket(key: string | undefined): void;

    /** Jig's events in this runtime (`JIG_EVENTS`, such as a workflow's stage move): a connector publishes one, a host or
     *  another connector listens. A listener that throws does not stop the others, nor the publisher. Always present in a
     *  Jig runtime; optional here only so that a test's stand-in need not have it. */
    readonly events?: {
        emit(name: string, payload: unknown): void;
        /** Returns the function that stops listening. */
        on(name: string, listener: (payload: unknown) => void): () => void;
    };

    /** Makes other tool calls for the call that is running. Only the `call.jig` a tool is handed has a call to act for:
     *  the API a connector keeps from `register` rejects. Optional here only so that a test's stand-in need not have it. */
    readonly calls?: {
        /**
         * Runs one call through the path an agent's call takes: judged by the rules, asked about when they say ask, run,
         * cleaned and recorded, under a new call id with the running call as its parent. Its origin is the running tool's
         * (a workflow's calls are `"workflow"`); the runtime sets it and nothing in `request` can. A call to a tool that is
         * already running up the chain is refused, and the chain is short. Refused and declined calls come back as a
         * result with `isError`; the promise rejects only when there is no call to act for.
         */
        run(request: NestedCall, signal?: AbortSignal): Promise<NestedCallResult>;
    };

    readonly secrets: {
        /** Resolves a reference such as `pass:github/token` through an allowed backend. The value is
         *  redacted from every tool result until Pi exits. */
        resolve(ref: string, signal?: AbortSignal): Promise<string>;
    };

    /** What jig-core knows about environments, so a tool can refuse an action by kind, such as never in production,
     *  whatever a company names its environments. */
    readonly environments: {
        /** The kind of an environment name: built in, configured or added by a company plugin. A name nobody defined
         *  counts as production. */
        kindOf(name: EnvironmentName): EnvironmentKind;
        /** Every environment that is defined, with its kind and who defined it: the built-in ones first, then a company
         *  plugin's, then yours. A name nobody defined is not in it (it counts as production). */
        list(): readonly EnvironmentInfo[];
    };

    /** Tunnel providers a company plugin registers, for tools that need a network route of their own, such as a
     *  database connection. */
    readonly tunnels: {
        /** Registering the same name again replaces the provider. */
        register(name: string, provider: TunnelProvider): void;
        /** Opens a tunnel through a registered provider. Throws when no provider has this name, or when the tunnel it
         *  gives is not valid. A tunnel whose provider did not say its kind is a `forward`. */
        open(name: string, target: { host: string; port: number }, signal?: AbortSignal): Promise<OpenedTunnel>;
    };

    /** Transports a company plugin provides for its systems. A tool configured with a transport's name sends its HTTP
     *  requests through it instead of calling the network itself. */
    readonly transports: {
        /** Registering the same name again replaces the transport. */
        register(name: string, transport: Transport): void;
        /** Sends one request through a registered transport. Throws when no transport has this name. */
        request(name: string, request: TransportRequest, signal?: AbortSignal): Promise<TransportResponse>;
    };

    /** Sign-in services a company plugin provides for its systems, such as a single sign-on gateway. Tools such
     *  as jig-jira and jig-logs use one when their configuration names it instead of a secret reference. */
    readonly signIn: {
        /** Registering the same name again replaces the service. */
        register(name: string, service: SignInService): void;
        /** The headers that authenticate one request. Their values are redacted from every tool result, like
         *  secrets. Throws when no service has this name. */
        headers(name: string, request: SignInRequest, signal?: AbortSignal): Promise<Readonly<Record<string, string>>>;
    };

    /**
     * Sends one HTTP request with a credential that jig-core reads for it, so plugin code never sees the value. It never
     * follows a redirect (a 3xx comes back with its `location`), caps the reply, and throws an `HttpError` with a `code`
     * for a request that got no reply. Requests that share one `signal` read a secret once, so the several requests of
     * one call may pass the same signal (`AbortSignal.any([])` makes one when the call has none). See
     * `plugin-contract.md` and `sign-in-and-transports.md` in
     * `plugins/jig-core/docs/`.
     */
    readonly http: {
        request(request: HttpRequest, signal?: AbortSignal): Promise<HttpResponse>;
    };

    /** Replaces customer personal data with tokens that stay the same all day. Throws if it cannot mask;
     *  the caller then drops the result. */
    readonly mask: {
        text(input: string): string;
        value<T>(input: T): T;
    };

    /** Background watches. The host's backend keeps and polls them, so every call but `registerKind` waits for it. Where
     *  the host has none, `start` rejects and there is nothing to list, stop or resume. */
    readonly watches: {
        /** Says how a kind of watch is polled. Never throws: a kind that cannot be run is named in the host's status. */
        registerKind<Spec, State>(kind: WatchKind<Spec, State>): void;
        /** Starts a watch and gives its id. The runtime says who it belongs to: the session, its ticket and its run. Rejects
         *  when the spec is refused, or when Jig's rules would not let it be polled with nobody to ask. */
        start<Spec>(watch: StartWatch<Spec>): Promise<string>;
        list(filter?: WatchFilter): Promise<readonly WatchInfo[]>;
        get(id: string): Promise<WatchInfo | undefined>;
        /** False when no open or paused watch has this id. */
        stop(id: string): Promise<boolean>;
        /** Polls a paused watch again. False when no paused watch has this id. */
        resume(id: string): Promise<boolean>;
    };

    /** What company plugins add at start-up. Personal configuration wins over it, and the floor holds. */
    readonly config: {
        addEnvironments(environments: Readonly<Record<EnvironmentName, EnvironmentConfig>>): void;
        addRules(rules: readonly Rule[]): void;
        addClassifyRules(rules: readonly ClassifyRule[]): void;
        /** Paths Pi's own file tools must not touch, on top of the built-in ones: `secret` paths are neither read nor
         *  written, `guarded` paths can be read but not written. Each path is absolute or starts with `~/`. This can only
         *  add: the built-in paths and the user's own cannot be removed. */
        addProtectedPaths(paths: { secret?: readonly string[]; guarded?: readonly string[] }): void;
        /** Commands that a secret reference `cmd:<name>` may run, by name: `{ gh: ["gh", "auth", "token"] }`. The first
         *  word is the program, the rest its arguments; no shell is used. A name the user also declares in `jig.json`
         *  (`secrets.commands`) takes the user's command. They run only when `cmd` is in `secrets.backends`. */
        addSecretCommands(commands: Readonly<Record<string, readonly string[]>>): void;
        /** Turns secret backends on (`pass`, `env`, `keychain`, `op`, `cmd`, `file`) for the references a company's sign-in and
         *  settings name, so each user need not add them. A company plugin is code that already runs in Pi with the user's
         *  rights, so this gives it nothing new; the user keeps the last word, because `secrets.disabledBackends` in `jig.json`
         *  turns any backend off whoever turned it on. Without a company plugin the default stays `pass` alone, and `/jig`
         *  lists the backends that are on and who enabled them. A name that is not a backend is a configuration problem
         *  named `company`. */
        enableSecretBackends(backends: readonly string[]): void;
        /** Field names that hold personal data in a company's own systems. The masker treats them like its
         *  built-in personal fields and turns their values into `personal#` tokens. */
        addMaskFields(fields: readonly string[]): void;
        /** A plugin's own section of jig.json, such as `git` or `lens`. jig-core reports a top-level key that
         *  neither jig-core nor a plugin registered as an unknown field. `validate` returns error messages that
         *  name the key; with errors, `section()` returns undefined and the plugin uses its defaults.
         *
         *  When a company plugin gave defaults for the section (`addSectionDefaults`), `validate` is given the user's
         *  section laid over them, so the user writes only what they change, and a field that only the user can give
         *  may be missing from the defaults.
         *
         *  `replace` names keys whose object in the user's section replaces the company's whole instead of merging
         *  into it. Use it where an object is one choice among several, such as an `auth` of `{ transport }` or of
         *  `{ token }`: merged, the two would make a mix that is neither. A key is a path from the section's root,
         *  with `*` for any one name: `auth`, `backend.auth`, `services.*.ci.auth`.
         *
         *  `oneOf` lists keys in one object that exclude each other, such as `["backend.auth", "backend.transport"]`:
         *  when the user's section sets one of them, the company's value for the others is dropped.
         *
         *  `union` names lists that add up instead of being replaced, such as the folders a company and the user both
         *  read from: the result is the company's entries first, then the user's, each once. A key is a path, as for
         *  `replace`.
         *
         *  `first` names ordered maps whose keys of the user's come before the company's, such as `accounts`: the map is
         *  read in order, and the user's more specific entry must be tried before a company's broader one. A key is a
         *  path, as for `replace`. */
        registerSection(
            name: string,
            validate: (raw: unknown) => readonly string[],
            options?: {
                replace?: readonly string[];
                oneOf?: readonly (readonly string[])[];
                union?: readonly string[];
                first?: readonly string[];
                /** The section's sign-in methods. Declared with the section, so ownership is structural. */
                methods?: readonly OnboardingMethod[];
                /** What the section needs from a person, in the plugin's words: setup asks it, and doctor says the
                 *  section is not set up. Declared with the section, like its methods. */
                setup?: OnboardingSetup;
            },
        ): void;
        /** A company plugin's defaults for a plugin's section, such as its log backend or its service catalog. Your own
         *  section in jig.json is laid over them: objects merge key by key, any other value of yours replaces theirs,
         *  a key the plugin named in `registerSection`'s `replace` is replaced whole, and a list it named in `union`
         *  has theirs first and then yours. The result is checked by the
         *  plugin's own validation. With no section of your own, the defaults alone are checked: when they are not
         *  valid (a field only the user can give is missing), the plugin is not configured, no problem is reported,
         *  and `/jig` says the company defaults are incomplete. */
        addSectionDefaults(name: string, defaults: unknown): void;
        /** The section as loaded at the last session start, after validation: the user's, laid over the company's
         *  defaults when it gave some. Undefined when absent or invalid. `ui` is jig-core's own page-theme section. */
        section(name: string): unknown;
        /** What the section's own check said about the user's section, as loaded at the last session start: its messages,
         *  in order, each naming the key. Empty when the section loaded, is not in the file, or nobody registered it. A
         *  tool that finds `section()` undefined asks this to tell "set up wrongly" (a message to quote) from "not set up". */
        problems(name: string): readonly string[];
    };

    /** The paths Pi's file tools must not touch, so that a sandbox for `bash` can hide the same ones. */
    readonly protectedPaths: {
        /** Every entry, with its kind and where it came from: the built-in ones, your `jig.json` and company plugins. */
        list(): readonly ProtectedPathInfo[];
    };

    /** The sandbox around `bash`, when a plugin provides one. */
    readonly sandbox: {
        /** Says that `bash` runs in this sandbox. `/jig` and session start report it, and `exec.run` refuses a program in a
         *  place the sandbox can write. Registering again replaces the provider. */
        register(provider: SandboxProvider): void;
        /** True when a command can be run in the sandbox now: a provider is registered, it is active, and it can `run`. */
        readonly canRun: boolean;
        /** Runs a shell command in the sandbox, as `bash` would. Rejects when `canRun` is false, so a plugin never runs a
         *  command outside the sandbox by asking for the sandbox. */
        run(command: string, options: SandboxRunOptions): Promise<SandboxRunResult>;
        /** Whether a command in the sandbox can write this real path (absolute, links followed), as `exec.run` asks before
         *  it runs a program: false when no sandbox is active, true when the sandbox cannot answer. A connector asks it
         *  before it hands a file to a program that reads it as code or configuration (a Helm chart, a kubeconfig).
         *  Always present in a Jig runtime; optional here only so that a test's stand-in need not have it. */
        canWrite?(real: string): boolean;
    };

    /** Checks other plugins add to every call. See `Gate`. */
    readonly gates: {
        /** A gate that is not a function or has no name is a `TypeError`. Registering the same name again replaces it. */
        register(gate: Gate): void;
    };

    /** The queue jig-core's questions wait in. Pi has one dialog slot, so questions are asked one at a time. */
    readonly approvals: {
        /** Runs `job` when no question is open and holds the queue until it ends, so a plugin that asks the user
         *  something of its own (a sandbox asking about a host) never opens a question over one of jig-core's. A job
         *  that fails does not stop the ones behind it. */
        inTurn<T>(job: () => Promise<T>): Promise<T>;
    };

    /**
     * Lines for `/jig` that a plugin wants the user to see about its own state, such as a safety check that the user turned
     * off. Always present in `jig-core`; optional here only so that a test's stand-in for `jig-core` need not have it.
     */
    readonly status?: {
        /** `lines` is asked each time `/jig` runs, and returns nothing when there is nothing to say. Each line is cut to one
         *  line of 300 characters. Registering the same `plugin` again replaces its lines. */
        register(plugin: string, lines: () => readonly string[]): void;
    };

    /**
     * What this company's people must supply, for `/jig setup` and `/jig doctor`: the company writes the list once, in its
     * own order and words, and setup asks only what is still missing. Optional: a plugin without a list falls back to the
     * section validators. Always present in `jig-core`; optional here only so that a test's stand-in need not have it.
     */
    readonly onboarding?: {
        /** Registers the list. Registering again replaces it; one company plugin's list applies, the active one's. */
        register(entry: OnboardingEntry): void;
    };

    /**
     * Company profiles: several company plugins can be loaded, and only the one the work at hand belongs to applies. Always
     * present in `jig-core`; optional here only so that a test's stand-in for `jig-core` need not have it. See
     * jig-core's `docs/profiles.md`.
     */
    readonly profiles?: {
        /**
         * Registers a company plugin under a name (the `plugin` of a `profiles` entry in `jig.json`) and returns a view of this
         * API for it. What the plugin gives through that view (`config.addEnvironments`, `addRules`, `addClassifyRules`,
         * `addSecretCommands`, `enableSecretBackends`, `addSectionDefaults` and `status.register`) applies only while its
         * company is active; `addProtectedPaths` and `addMaskFields` apply always, because they can only protect. Everything
         * else on the view is the plain API. A plugin that never registers keeps working as before: what it adds through
         * `jig()` applies always. Registering the same name again replaces the earlier registration.
         */
        register(name: string, options: ProfileRegistration): JigApi;
        /** Which company is active now, and why. A copy. */
        active(): ProfileSelection;
    };

    /** Runs programs from an argument list, never a shell. */
    readonly exec: {
        /** Refuses a program whose real path is in a folder the agent's shell can write: the working folder, and with a
         *  sandbox registered, every place the sandbox lets `bash` write. A program planted there would run with your
         *  credentials. `git`, `gh` and `glab` are also refused in a repository whose own `.git/config` would run a command,
         *  because all three start git. */
        run(file: string, args: readonly string[], options?: RunOptions): Promise<RunResult>;
        /** git with hooks, `core.fsmonitor` and prompts off. Refuses to run when the repository's `.git/config`
         *  holds a setting that would run a command, because the agent's shell can write that file. */
        git(repo: string, args: readonly string[], options?: RunOptions): Promise<RunResult>;
    };
}

/** What a company plugin tells jig-core when it registers (`profiles.register`). */
export interface ProfileRegistration {
    /** The company's name as people read it. The merged skills get a section `## <displayName> rules`. */
    displayName: string;
    /** Absolute folder with `<skill-name>.md` files: the company's rules for generic skills, plain Markdown with no front matter. */
    overlays?: string;
    /** Names of the skills the company ships that have no generic counterpart. They are listed for the model only while the
     *  company is active. */
    skills?: readonly string[];
    /** Remote patterns this company's repositories usually match, such as `github.com:Acme/*`; setup offers them as a scope. */
    remotes?: readonly string[];
    /** Called when the company becomes active or dormant, and once at session start with the state it begins in: where a
     *  plugin hides or shows the tools only it has (`exposure: "hidden"` when dormant). It must not throw; if it does, the
     *  error is reported by `/jig`. */
    onChange?(active: boolean): void;
}

/** Which company is active and why (`profiles.active`, `/profile`). */
export interface ProfileSelection {
    /** `session`: `/profile <name>`; `explicit`: `profile` in `jig.json`; `folder` and `remote`: `auto` matched; `sole`: no
     *  profiles are configured and one company plugin is loaded; `none`: no company is active. */
    reason: "session" | "explicit" | "folder" | "remote" | "sole" | "none";
    /** The profile's name, or undefined when no company is active. */
    profile?: string;
    /** The name the active company plugin registered under, or undefined. */
    plugin?: string;
    /** One sentence that says why. */
    why: string;
}
