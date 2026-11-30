// The few shapes of JSON Schema the two tools' parameters are made of.
import type { JsonSchema } from "@clawdbuilder/jig-protocol";

export const choice = (values: readonly string[], description: string): JsonSchema => ({
    type: "string",
    enum: [...values],
    description,
});

export const text = (description: string, maxLength: number): JsonSchema => ({
    type: "string",
    minLength: 1,
    maxLength,
    description,
});

export const integer = (description: string, maximum?: number): JsonSchema => ({
    type: "integer",
    minimum: 1,
    ...(maximum === undefined ? {} : { maximum }),
    description,
});

/** A list of short names. */
export const strings = (description: string): JsonSchema => ({
    type: "array",
    items: { type: "string", minLength: 1, maxLength: 100 },
    maxItems: 30,
    description,
});
