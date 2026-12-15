/**
 * Connects the global store to a data source:
 *  - 'live' with Supabase configured: polls the agents table (see dbsource.ts)
 *  - 'live' without Supabase: WebSocket to the local Agent Office service (see live.ts)
 *  - 'demo': in-browser simulator (see demo.ts). Never touches the network.
 * Switching mode clears all agents/activity first so the two never mix.
 */
import { useEffect } from 'react';
import { useOfficeStore, type DataMode } from '../state/store.ts';
import { DemoSimulator } from './demo.ts';
import { DbSource } from './dbsource.ts';
import { LiveConnection, liveSocketUrl, setActiveConnection } from './live.ts';

export { liveControls } from './live.ts';

const DB_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const DB_KEY = import.meta.env.VITE_SUPABASE_KEY as string | undefined;

export function useDataSource(mode: DataMode): void {
  useEffect(() => {
    const store = useOfficeStore.getState();
    store.clearAll();
    store.setConnection({
      mode,
      status: 'idle',
      attempts: 0,
      nextRetryAt: undefined,
      lastMessageAt: undefined,
      serverVersion: undefined,
      providers: [],
    });

    if (mode === 'demo') {
      const sim = new DemoSimulator({ sink: store });
      store.setConnection({ status: 'open', providers: ['demo'], lastMessageAt: Date.now() });
      sim.start();
      return () => {
        sim.dispose();
        useOfficeStore.getState().clearAll();
      };
    }

    // Escritório hospedado com a base Kapinha: lê a Supabase em vez do serviço local.
    if (DB_URL && DB_KEY) {
      const db = new DbSource({ url: DB_URL, key: DB_KEY, sink: store });
      store.setConnection({ status: 'open', providers: ['claude-code'], lastMessageAt: Date.now() });
      db.start();
      return () => {
        db.dispose();
        useOfficeStore.getState().clearAll();
      };
    }

    const conn = new LiveConnection({ url: liveSocketUrl(), sink: store });
    setActiveConnection(conn);
    conn.start();

    // Coming back to the tab / network: don't wait for the backoff timer.
    const onVisible = () => {
      if (document.visibilityState === 'visible') conn.retryNow();
    };
    const onOnline = () => conn.retryNow();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      conn.stop();
      setActiveConnection(null);
      useOfficeStore.getState().clearAll();
    };
  }, [mode]);
}
