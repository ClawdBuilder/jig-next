// The order calls run in: a tool that is `sequential` runs alone and after every call before it; the rest run together.
// Only the running is queued, never the wait for a person.
export type Lane = <T>(alone: boolean, job: () => Promise<T>) => Promise<T>;

export function createLane(): Lane {
    let barrier: Promise<unknown> = Promise.resolve();
    const open = new Set<Promise<unknown>>();
    return <T>(alone: boolean, job: () => Promise<T>): Promise<T> => {
        const after = alone ? Promise.allSettled([barrier, ...open]) : barrier;
        const turn = after.then(() => job());
        const settled = turn.then(
            () => undefined,
            () => undefined,
        );
        if (alone) barrier = settled;
        else {
            open.add(settled);
            void settled.then(() => open.delete(settled));
        }
        return turn;
    };
}
