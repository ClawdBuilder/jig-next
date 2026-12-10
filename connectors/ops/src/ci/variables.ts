// The variables or build parameters of a trigger, as its preview shows them: a name and the whole value, quoted as JSON,
// each on a line of its own. A value is shown exactly as it is sent, never cut, and the checks of a call (see check.ts) refuse
// the characters that could make a quoted value look like something else, so the person who approves reads what is sent.

/** The label and one line for each parameter, `NAME = "value"`, or the label and `none` when there are none. */
export function variableLines(
    label: string,
    entries: ReadonlyArray<readonly [string, string]>,
    none = "none",
): string[] {
    if (entries.length === 0) return [`${label} ${none}`];
    return [label, ...entries.map(([name, value]) => `  ${name} = ${JSON.stringify(value)}`)];
}
