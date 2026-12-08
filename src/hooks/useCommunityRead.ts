import { useCallback, useEffect, useRef, useState } from 'react';
import { logWarning } from '../utils/logger';

export function useCommunityRead<T>(
  read: (signal: AbortSignal) => Promise<T>,
  failureMessage: string,
  { refreshKey = 0, pollMs = 0 } = {},
) {
  const [data, setData] = useState<T | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(false);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    request.current?.abort();
    if (!navigator.onLine) {
      request.current = null;
      setRefreshing(false);
      setError(true);
      return;
    }

    const ctrl = new AbortController();
    request.current = ctrl;
    setRefreshing(true);
    try {
      const next = await read(ctrl.signal);
      if (ctrl.signal.aborted) return;
      setData(next);
      setFetchedAt(Date.now());
      setError(false);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(true);
      if (navigator.onLine) logWarning(failureMessage, err);
    } finally {
      if (request.current === ctrl) {
        request.current = null;
        setRefreshing(false);
      }
    }
  }, [read, failureMessage]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const poll = pollMs > 0 ? setInterval(() => {
      if (document.visibilityState !== 'hidden' && !request.current) void refresh();
    }, pollMs) : undefined;
    window.addEventListener('online', refresh);
    return () => {
      mounted.current = false;
      request.current?.abort();
      request.current = null;
      clearInterval(poll);
      window.removeEventListener('online', refresh);
    };
  }, [refresh, refreshKey, pollMs]);

  return { data, error, fetchedAt, refreshing, refresh };
}
