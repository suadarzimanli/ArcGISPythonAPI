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
import { api, isAbortError, type ConnectionInfo } from "./api";

type ConnectionStatus = "loading" | "ready" | "error";

interface ConnectionContextValue {
  info: ConnectionInfo | null;
  status: ConnectionStatus;
  error: string | null;
  busy: boolean;
  refresh: () => Promise<void>;
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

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

    try {
      // Prefer GET when we have no connection yet — POST /refresh is for reloading .env on a live API.
      const data =
        refresh && infoRef.current
          ? await api.refreshConnection(controller.signal)
          : await api.getConnection(controller.signal);
      if (myGeneration !== generationRef.current) return;
      setInfo(data);
      setError(null);
      setStatus("ready");
    } catch (err) {
      if (isAbortError(err) || myGeneration !== generationRef.current) return;
      // Keep last good connection info on refresh failure.
      if (!refresh || !infoRef.current) {
        setInfo(null);
        setStatus("error");
      }
      setError(err instanceof Error ? err.message : "Connection failed");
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
