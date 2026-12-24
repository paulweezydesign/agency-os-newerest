import { useCallback, useEffect, useRef, useState } from "react";

export type ScreenData<T> = {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
};

/** One loader per screen, with a reload action for errors and mutations. */
export const useScreenData = <T,>(loader: () => Promise<T>, deps: readonly unknown[] = []): ScreenData<T> => {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const hasData = useRef(false);

  useEffect(() => {
    let active = true;
    if (!hasData.current) setLoading(true);
    setError(null);
    loaderRef.current()
      .then((result) => {
        if (active) {
          hasData.current = true;
          setData(result);
        }
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Something went wrong");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, loading, error, reload };
};

/** Re-runs a loader on an interval, for live runs and ingestion progress. */
export const usePolling = (callback: () => void, intervalMs: number, active: boolean) => {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => callbackRef.current(), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, active]);
};
