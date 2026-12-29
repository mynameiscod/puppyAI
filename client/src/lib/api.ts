import axios, { AxiosError } from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';

export const http = axios.create({ baseURL: '/api', headers: { 'X-Puppy': '1' } });
http.interceptors.response.use(undefined, (e: AxiosError) => {
  if (e.response?.status === 401 && !e.config?.url?.startsWith('/auth')) window.location.assign('/signin');
  return Promise.reject(e);
});

export const errorText = (e: unknown) =>
  (e instanceof AxiosError && (e.response?.data as { error?: string } | undefined)?.error) || 'Could not reach Puppy. Check that the server is running and try again.';

/** Keeps the last good data while reloading, and ignores an answer that arrives after a newer request. */
export function useApi<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const id = ++latest.current;
    setLoading(true);
    try {
      const res = await http.get<T>(url);
      if (id === latest.current) { setData(res.data); setError(''); }
    } catch (e) {
      if (id === latest.current) setError(errorText(e));
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [url]);
  useEffect(() => { void reload(); return () => { latest.current++; }; }, [reload]);
  return { data, error, loading, reload };
}

export function usePolling(active: boolean, run: () => void, ms = 2500) {
  useEffect(() => {
    if (!active) return;
    const t = setInterval(run, ms);
    return () => clearInterval(t);
  }, [active, run, ms]);
}
