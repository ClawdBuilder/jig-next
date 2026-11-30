// What the model reads about the `logs` tool: its description and its parameters, as a plain JSON Schema. Both have
// to be true in every agent, with or without the logs skill.
import type { JsonSchema } from "@clawdbuilder/jig-protocol";
import { MAX_PHRASE_CHARS, MAX_QUERY_CHARS, MAX_SIZE, MAX_TERM_CHARS, MAX_TERMS } from "./limits.ts";
import { MAX_CHARS, MIN_CHARS } from "./line.ts";
import { LOGS_ACTIONS } from "./params.ts";

export const LOGS_DESCRIPTION =
    "Read-only search of the configured log sources (Elasticsearch, OpenSearch, an OpenSearch Dashboards or Kibana " +
    "proxy, or Loki). Action sources lists the environments that can be searched. Action search (the default) takes " +
    "an environment and exactly one of phrase or query, and answers with a header line, any gaps in what was " +
    "searched, and one line per hit. Start with a narrow window around the event and widen step by step. In " +
    "production results personal data is masked: each value becomes a token that stays the same all day.";

const text = (maxLength: number, description: string) => ({ type: "string", minLength: 1, maxLength, description });

const terms = (description: string) => ({
    type: "array",
    items: { type: "string", minLength: 1, maxLength: MAX_TERM_CHARS },
    minItems: 1,
    maxItems: MAX_TERMS,
    description,
});

const integer = (minimum: number, description: string, maximum?: number) => ({
    type: "integer",
    minimum,
    ...(maximum === undefined ? {} : { maximum }),
    description,
});

/** A new schema each time, so no host can change another's. */
export function logsInput(): JsonSchema {
    return {
        type: "object",
        properties: {
            action: {
                type: "string",
                enum: [...LOGS_ACTIONS],
                description: [
                    "What to do. Default search.",
                    "- search: search one environment's logs",
                    "- sources: list the configured environments; takes no other parameter",
                ].join("\n"),
            },
            phrase: text(
                MAX_PHRASE_CHARS,
                "An exact phrase in the message: an id or an error text. Give phrase or query.",
            ),
            query: text(
                MAX_QUERY_CHARS,
                "A query in the backend's language: Lucene (a AND b), or for Loki a LogQL pipeline that starts with |. " +
                    "Give phrase or query.",
            ),
            environment: text(64, "Where to search: a configured environment (see action sources). Search needs it."),
            window: {
                type: "string",
                pattern: "^[1-9][0-9]{0,4}[mhd]$",
                description:
                    "Window ending now: 30m, 2h, 1d; at most the configured longest window (7d by default). Default 2h. " +
                    "Not with from and to.",
            },
            from: {
                type: "string",
                description:
                    "Start, ISO 8601 with a timezone. Omit to to end now; within the longest window (7d by default) of now.",
            },
            to: {
                type: "string",
                description:
                    "End (exclusive), ISO 8601 with a timezone; within the longest window (7d by default) of from.",
            },
            size: integer(1, "Hits to fetch. Default 50.", MAX_SIZE),
            order: {
                type: "string",
                enum: ["asc", "desc"],
                description: "asc (default): the oldest hits of the window. desc: the newest.",
            },
            match: terms("Show only hits whose message contains all these plain texts (ignoring case)."),
            exclude: terms("Hide hits whose message contains any of these plain texts."),
            around: text(MAX_TERM_CHARS, "Show each hit as a window around the first occurrence of this text."),
            chars: integer(MIN_CHARS, "Characters per hit: 300, or 4000 when 3 or fewer are shown.", MAX_CHARS),
            offset: integer(0, "First hit to show among the fetched ones; a page holds up to 20."),
        },
        additionalProperties: false,
    };
}
