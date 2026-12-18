// Setting up one detected agent from the workbench: choosing its profile folder, previewing the exact changes
// `jig setup <agent>` would make in that profile and in `agents.<agent>.configDir`, and applying that review by a
// single-use token. Plain JSON sent to the page as it is.
/** Which profile folder a setup uses: the separate Jig profile, or the agent's usual one. */
export type UiSetupProfile = "separate" | "usual";

/** What the workbench knows of an agent's saved profile in jig.json. */
export interface UiAgentProfileInfo {
    /** Which folder the saved `agents.<agent>.configDir` names: the separate one, the usual one, or a custom folder. */
    saved?: "separate" | "usual" | "custom";
    savedDir?: string;
    /** True when a company file locks `agents`, `agents.<agent>` or its `configDir`. */
    locked?: boolean;
    separateDir: string;
    usualDir: string;
    envVar: string;
}

/** One change a setup or removal would make, in the shape `jig setup --dry-run --json` gives. */
export interface UiSetupChange {
    kind: string;
    target: string;
    summary: string;
}

/** What the person does once after setting up a separate profile, and any adapter install steps. */
export interface UiSetupNextSteps {
    about?: string;
    /** The exact command to sign in inside that profile, or to open the agent there for its /login. */
    signInCommand?: string;
    /** What to do after that command, such as `/login inside Claude Code`. */
    signInThen?: string;
    /** A short command to start the agent in that profile by hand. Never writes a shell rc file. */
    launchCommand?: string;
    /** The adapter's own install steps, such as Claude Code's plugin commands. */
    commands?: string[];
    notes?: string[];
}

/** What the page sends to preview one agent's setup or removal. */
export interface UiSetupRequest {
    agent: string;
    profile: UiSetupProfile;
    /** The folder for a separate profile, absolute or starting with `~/`; left out for the defaults. */
    dir?: string;
    /** Default: install. `remove` takes out what setup recorded. */
    action?: "install" | "remove";
}

/** The jig.json change a setup or removal writes. */
export interface UiSetupJigChange {
    /** `write` when jig.json is made, else `merge`. */
    kind?: string;
    /** A plain sentence for the review list. */
    summary?: string;
    /** The dotted key, `agents.<agent>.configDir`. */
    key: string;
    file: string;
    /** The portable path or `~/...` written for an install. */
    value?: string;
    /** True when a removal takes the key out. */
    remove?: boolean;
    /** Unified diff of the person's own jig.json with credentials hidden. */
    diff?: string;
}

/** What setting up or removing one agent would do. */
export interface UiSetupPreview {
    agent: string;
    action: "install" | "remove";
    profile: UiSetupProfile;
    /** The resolved profile folder this plan targets (an absolute path). */
    profileDir: string;
    envVar: string;
    changes: UiSetupChange[];
    jigConfigFile: string;
    jigConfigChange?: UiSetupJigChange;
    warnings: string[];
    problems: string[];
    nextSteps?: UiSetupNextSteps;
    /** Single use, short lived, and bound to exactly this plan. Present only when there are problems none and changes. */
    token?: string;
}

/** What applying a reviewed setup came to, or a refusal in words a person can read. */
export type UiSetupResult =
    | {
          ok: true;
          agent: string;
          action: "install" | "remove";
          profile: UiSetupProfile;
          profileDir: string;
          message: string;
          history?: string;
          nextSteps?: UiSetupNextSteps;
      }
    | { ok: false; status: 400 | 403 | 404 | 409 | 410 | 500; message: string };

/** The setup requests the CLI builds: only it knows profile folders and runs the adapters. */
export interface UiSetupController {
    /** Checks a request and says what it would do, writing nothing. */
    preview(request: UiSetupRequest): UiSetupPreview | Promise<UiSetupPreview>;
    /** Applies exactly what a preview offered, by its single-use token. */
    apply(token: string): UiSetupResult | Promise<UiSetupResult>;
}
