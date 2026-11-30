// Cleaning what a call gives back: redact, mask where the environment asks for it, then cap, so a spill file holds only
// what the model could have seen. Every failure here withholds the result: it is never passed on unchecked.
import type { RuntimeState } from "./state.ts";
import { CAP_CHARS, capResult, textOf } from "./cap.ts";

export interface RawOutput {
    text: string;
    data?: unknown;
}

export interface CleanedOutput {
    text: string;
    data?: unknown;
    spill?: string;
    /** True when nothing of the tool's result is in `text`. */
    withheld: boolean;
}

/** The data as it would travel: plain JSON. An object of a class could show strings that a walk over it never sees. */
function asJson(data: unknown): unknown {
    if (data === undefined) return undefined;
    const text = JSON.stringify(data);
    return text === undefined ? undefined : (JSON.parse(text) as unknown);
}

const withheld = (why: string): CleanedOutput => ({ text: `result withheld: ${why}`, withheld: true });

export function cleanOutput(state: RuntimeState, raw: RawOutput, masked: boolean, callId: string): CleanedOutput {
    let text: string;
    let data: unknown;
    try {
        text = state.redactor.text(raw.text);
        data = state.redactor.value(asJson(raw.data));
    } catch {
        return withheld("it could not be redacted");
    }
    if (masked) {
        try {
            text = state.masker.text(text);
            if (data !== undefined) data = state.masker.value(data);
        } catch {
            return withheld("it could not be masked");
        }
    }
    try {
        const spillTo = { stateDir: state.stateDir, sessionId: state.sessionId };
        const capped = capResult([{ type: "text", text }], { ...spillTo, toolCallId: callId });
        // The data would carry what was just cut from the text, so it does not go along.
        if (capped !== undefined) {
            return {
                text: textOf(capped.content),
                ...(capped.spill === undefined ? {} : { spill: capped.spill }),
                withheld: false,
            };
        }
        const json = data === undefined ? "" : JSON.stringify(data);
        if (json.length <= CAP_CHARS) return { text, ...(data === undefined ? {} : { data }), withheld: false };
        const long = capResult([{ type: "text", text: json }], { ...spillTo, toolCallId: `${callId}.data` });
        const where = long?.spill === undefined ? "It could not be saved." : `It is in ${long.spill}.`;
        return {
            text: `${text}\n\n[Structured data left out: ${json.length} characters. ${where}]`,
            ...(long?.spill === undefined ? {} : { spill: long.spill }),
            withheld: false,
        };
    } catch {
        return withheld("Jig could not process it");
    }
}
