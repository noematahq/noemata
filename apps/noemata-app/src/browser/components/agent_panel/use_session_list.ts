import { useCallback, useState } from 'react';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import { useClient } from '../../client/use_client.ts';

export interface SessionList {
  sessions: SessionSummary[];
  loading: boolean;
  error: string | undefined;
  /** Fetch the list — call when the picker opens. */
  load(): void;
}

/** Lazily loads the workspace's agent sessions for the session picker. */
export function useSessionList(): SessionList {
  const client = useClient();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(() => {
    setLoading(true);
    setError(undefined);
    void (async () => {
      try {
        const { data } = await client.get('/internal/agent/sessions');
        setSessions(data.sessions);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, [client]);

  return { sessions, loading, error, load };
}
