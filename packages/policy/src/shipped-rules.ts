// The shell rules Jig ships: forge writes made with `gh` and `glab` are refused, because Jig's own `pr` and `release`
// tools show the change before it is sent. Reading with either program is left alone. Starting, stopping or opening
// Jig's own workbench and daemon (`jig serve`, `jig daemon`, `jig ui`) asks a person: whoever gets a workbench address
// can answer approval questions in it, and a daemon outlives the agent that started it. They only ever make a decision
// stricter (see decide.ts), and a person's rule that names the command wins over them.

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

/** Jig's own command (`jig`, installed as `jig-v2`) running the workbench or the daemon. */
function askForJig(program: string): ShippedRule {
    return Object.freeze({
        program,
        sequences: Object.freeze([Object.freeze(["serve"]), Object.freeze(["daemon"]), Object.freeze(["ui"])]),
        decision: "ask",
        tool: "ui",
        pointer:
            "Jig's workbench can approve calls, and its daemon outlives this session: a person starts, stops and opens them.",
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
