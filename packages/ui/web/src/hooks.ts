import { useEffect, useState } from "react";
import { getJson } from "./api.ts";

export interface Loaded<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  /** When the last successful answer arrived, ISO 8601. Kept on a failed refresh, so stale data can say how old it is. */
  updatedAt?: string;
}

/** GETs a path whenever it or `revision` changes; keeps the last answer while the next one loads. `null` loads nothing. */
export function useJson<T>(path: string | null, revision: number): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ data: undefined, error: undefined, loading: path !== null });
  useEffect(() => {
    if (path === null) {
      setState({ data: undefined, error: undefined, loading: false });
      return undefined;
    }
    const controller = new AbortController();
    setState((before) => ({ ...before, loading: true }));
    getJson<T>(path, controller.signal).then(
      (data) => setState({ data, error: undefined, loading: false, updatedAt: new Date().toISOString() }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState((before) => ({ ...before, error: error instanceof Error ? error.message : String(error), loading: false }));
      },
    );
    return () => controller.abort();
  }, [path, revision]);
  return state;
}

/** The time, read again every `ms`: for words such as "closes in 8 min" that change while the page sits still. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** A value that follows `value` after it has stayed the same for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
