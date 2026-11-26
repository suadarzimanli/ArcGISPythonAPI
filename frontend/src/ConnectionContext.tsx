import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApiError,
  api,
  getApiBase,
  isAbortError,
  isGithubPagesWithoutApi,
  type ConnectionInfo,
} from "./api";

type ConnectionStatus = "loading" | "waking" | "ready" | "error";

interface ConnectionContextValue {
  info: ConnectionInfo | null;
  status: ConnectionStatus;
  error: string | null;
  busy: boolean;
  refresh: () => Promise<void>;
}

const WAKE_BACKOFF_MS = [2000, 5000, 10000] as const;
const MAX_WAKE_ATTEMPTS = WAKE_BACKOFF_MS.length;

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Network / unreachable API — worth retrying when a hosted backend may be cold. */
function isRetriableWakeFailure(err: unknown): boolean {
  if (isGithubPagesWithoutApi()) return false;
  if (!(err instanceof Error)) return false;
  if (isAbortError(err)) return false;
  if (err instanceof ApiError) {
    // status 0 / undefined = client-side reachability failure from request()
    if (err.status === undefined || err.status === 0) return true;
    // 502/503/504 while Render is spinning up
    if (err.status === 502 || err.status === 503 || err.status === 504) {
      return true;
    }
    return false;
  }
  return true;
}

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<ConnectionInfo | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const infoRef = useRef<ConnectionInfo | null>(null);
  infoRef.current = info;

  const load = useCallback(async (refresh = false) => {
    const myGeneration = ++generationRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setBusy(true);
    if (!refresh) setStatus("loading");

    const hosted = Boolean(getApiBase());
    const allowWake =
      hosted && !refresh && !isGithubPagesWithoutApi();

    let lastError: unknown = null;
    const maxAttempts = allowWake ? MAX_WAKE_ATTEMPTS + 1 : 1;

    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (myGeneration !== generationRef.current) return;

        try {
          const data =
            refresh && infoRef.current?.refresh_allowed
              ? await api.refreshConnection(controller.signal)
              : await api.getConnection(controller.signal);
          if (myGeneration !== generationRef.current) return;
          setInfo(data);
          setError(null);
          setStatus("ready");
          return;
        } catch (err) {
          if (isAbortError(err) || myGeneration !== generationRef.current) {
            return;
          }
          lastError = err;

          const canRetry =
            allowWake &&
            attempt < MAX_WAKE_ATTEMPTS &&
            isRetriableWakeFailure(err);

          if (!canRetry) break;

          setStatus("waking");
          setError(
            "Waking the API (free hosts can take 30–60s)…",
          );
          await sleep(WAKE_BACKOFF_MS[attempt] ?? 10000, controller.signal);
        }
      }

      if (myGeneration !== generationRef.current) return;

      // Keep last good connection info on refresh failure.
      if (!refresh || !infoRef.current) {
        setInfo(null);
        setStatus("error");
      }
      setError(
        lastError instanceof Error ? lastError.message : "Connection failed",
      );
    } finally {
      if (myGeneration === generationRef.current) {
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(false);
    return () => {
      generationRef.current += 1;
      controllerRef.current?.abort();
    };
  }, [load]);

  const value = useMemo(
    () => ({
      info,
      status,
      error,
      busy,
      refresh: () => load(true),
    }),
    [info, status, error, busy, load],
  );

  return (
    <ConnectionContext.Provider value={value}>
      {children}
    </ConnectionContext.Provider>
  );
}

export function useConnection() {
  const ctx = useContext(ConnectionContext);
  if (!ctx) {
    throw new Error("useConnection must be used within ConnectionProvider");
  }
  return ctx;
}
