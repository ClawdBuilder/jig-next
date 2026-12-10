// The tools' parameters as plain JSON Schema. A few builders with the names the schemas were first written with, so each
// schema reads as a list of fields; what they return is plain JSON, and nothing here validates. Jig's engine does not
// check a call against the schema either, so every bound a schema states is checked again in the tool's parseCall.

type Schema = Record<string | symbol, unknown>;

/** The key of the wrapper `Optional` puts around a schema, which `Object` takes off and leaves out of `required`. */
const OPTIONAL = Symbol("optional");

const withOptions = (base: Schema, options: Schema = {}): Schema => ({ ...base, ...options });

export const Type = {
    /** An object with these properties, and no other: every one is required unless it is `Optional`. */
    Object(properties: Readonly<Record<string, Schema>>, options: Schema = {}): Schema {
        const required = Object.entries(properties)
            .filter(([, schema]) => schema[OPTIONAL] === undefined)
            .map(([name]) => name);
        const plain = Object.fromEntries(
            Object.entries(properties).map(([name, schema]) => [
                name,
                (schema[OPTIONAL] as Schema | undefined) ?? schema,
            ]),
        );
        return {
            type: "object",
            properties: plain,
            ...(required.length === 0 ? {} : { required }),
            additionalProperties: false,
            ...options,
        };
    },
    /** A property an object does not require. Only `Object` reads the wrapper. */
    Optional: (schema: Schema): Schema => ({ [OPTIONAL]: schema }),
    String: (options?: Schema): Schema => withOptions({ type: "string" }, options),
    Integer: (options?: Schema): Schema => withOptions({ type: "integer" }, options),
    Number: (options?: Schema): Schema => withOptions({ type: "number" }, options),
    Boolean: (options?: Schema): Schema => withOptions({ type: "boolean" }, options),
};

/** A string that is one of `values`: `{ type: "string", enum: [...] }`, the form every model provider accepts. */
export function stringEnum(
    values: readonly string[],
    options: { description?: string; default?: string } = {},
): Schema {
    return {
        type: "string",
        enum: [...values],
        ...(options.description === undefined ? {} : { description: options.description }),
        ...(options.default === undefined ? {} : { default: options.default }),
    };
}
