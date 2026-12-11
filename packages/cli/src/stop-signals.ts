// Waiting for the person to stop a long-running command (`ui`, `serve`). The signals are listened for from the moment
// this is called, so a Ctrl+C while the command loads or starts is acted on once it is up, never left to Node, which
// would end the process with its files left behind.

export const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
export type StopSignal = (typeof STOP_SIGNALS)[number];

/** A stop request, listened for from the moment it is made. */
export interface StopRequest {
    /** Resolves when the person stops the command, or the caller aborts it. */
    readonly promise: Promise<void>;
    /** Stops listening. Until then a second signal is taken in, not left to Node, which would kill the process. */
    dispose(): void;
}

export function waitForStop(
    signal: AbortSignal | undefined,
    signals: readonly StopSignal[] = STOP_SIGNALS,
): StopRequest {
    let resolveStop: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
        resolveStop = resolve;
    });
    const stop = (): void => resolveStop();
    for (const name of signals) process.on(name, stop);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted === true) stop();
    return {
        promise,
        dispose() {
            for (const name of signals) process.off(name, stop);
            signal?.removeEventListener("abort", stop);
        },
    };
}
