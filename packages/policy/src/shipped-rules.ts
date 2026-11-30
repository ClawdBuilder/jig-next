// The shell rules Jig ships: forge writes made with `gh` and `glab` are refused, because Jig's own `pr` and `release`
// tools show the change before it is sent. Reading with either program is left alone. They only ever make a decision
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
]);
