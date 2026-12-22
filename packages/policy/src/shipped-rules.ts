// The shell rules Jig ships: forge writes made with `gh` and `glab` are refused, because Jig's own `pr` and `release`
// tools show the change before it is sent. Reading with either program is left alone. Starting, stopping or opening
// Jig's own workbench and daemon (`jig serve`, `jig daemon`, `jig ui`), and starting, stopping or resuming an agent
// through it (`jig work`, `jig runs stop`, `jig runs resume`) asks a person: whoever gets a workbench address can
// answer approval questions in it, a daemon outlives the agent that started it, and an agent must not start agents.
// Listing and reading runs is left alone. `jig watches` asks too, listing included: it shows and changes the watches of
// every session, and Jig's own `jig` tool keeps an agent to those of its session and ticket. They only ever make a
// decision stricter (see decide.ts), and a person's rule that names the command wins over them.

export interface ShippedRule {
    /** The program, by its base name: `gh`. */
    program: string;
    /** The subcommand words the rule covers, such as `["pr", "create"]`; flags between them do not matter. */
    sequences: readonly (readonly string[])[];
    decision: "ask" | "deny";
    /** Jig's tool that does the same thing with a preview. */
    tool: string;
    /** One line for the model: what to do instead. */
    pointer: string;
    /** Flags of the program that take the next word as their value, such as `--config-dir`: that word is not a
     *  subcommand. `-R` and `--repo` always are. */
    valueFlags?: readonly string[];
}

export interface ShippedHit {
    rule: ShippedRule;
    /** The program and subcommand words that matched, such as `gh pr create`. */
    matched: string;
}

function refuse(program: string, noun: string, verbs: string, tool: string): ShippedRule {
    return Object.freeze({
        program,
        sequences: Object.freeze(verbs.split(" ").map((verb) => Object.freeze([noun, verb]))),
        decision: "deny",
        tool,
        pointer: `Use Jig's \`${tool}\` tool. It shows the change before it is sent.`,
    });
}

/** Jig's own command (`jig` and the former `jig-v2` name) running the workbench or the daemon, or starting an agent. */
function askForJig(program: string): ShippedRule {
    return Object.freeze({
        program,
        sequences: Object.freeze([
            Object.freeze(["serve"]),
            Object.freeze(["daemon"]),
            Object.freeze(["ui"]),
            Object.freeze(["work"]),
            Object.freeze(["runs", "stop"]),
            Object.freeze(["runs", "resume"]),
            Object.freeze(["watches"]),
        ]),
        decision: "ask",
        tool: "ui",
        pointer:
            "Jig's workbench can approve calls, and its daemon outlives this session and starts agents: a person starts, stops and opens them. For the watches of your own session, use Jig's `jig` tool, action `watches`.",
        valueFlags: Object.freeze(["--config-dir"]),
    });
}

export const SHIPPED_RULES: readonly ShippedRule[] = Object.freeze([
    refuse("gh", "pr", "create close comment edit lock merge ready reopen revert review unlock update-branch", "pr"),
    refuse("gh", "release", "create delete delete-asset edit upload", "release"),
    refuse(
        "glab",
        "mr",
        "approve close create delete merge note rebase reopen revoke subscribe todo unsubscribe update",
        "pr",
    ),
    refuse("glab", "release", "create delete upload", "release"),
    askForJig("jig"),
    askForJig("jig-v2"),
]);
