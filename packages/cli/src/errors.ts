// A mistake in how the command was written, as opposed to something that went wrong while it ran. It exits with 2.
export class UsageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UsageError";
    }
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
