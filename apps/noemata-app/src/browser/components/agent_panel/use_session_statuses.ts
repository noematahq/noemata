import { useEffect, useState } from 'react';
import type { AgentSessionStatus } from '@noemata/specs/api/agent/agent_specs.ts';
import { sleep } from '@noemata/std/abort.ts';
import { useClient } from '../../client/use_client.ts';

/** Non-idle statuses keyed by session ID. */
export type SessionStatuses = Readonly<Record<string, AgentSessionStatus>>;

/** Interval between session-status requests. */
const POLL_INTERVAL_MS = 5000;

/** Polls session statuses while the panel is mounted. Failed requests keep the last response. */
export function useSessionStatuses(): SessionStatuses {
  const client = useClient();
  const [statuses, setStatuses] = useState<SessionStatuses>({});

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      while (!signal.aborted) {
        try {
          const { data } = await client.get('/internal/agent/session_statuses', { signal });
          // Reuse the previous object when statuses are unchanged.
          setStatuses((previous) =>
            JSON.stringify(previous) === JSON.stringify(data.statuses) ? previous : data.statuses,
          );
        } catch {
          // Ignore this failure; the next iteration retries.
        }
        await sleep(POLL_INTERVAL_MS, signal).catch(() => {});
      }
    })();
    return () => controller.abort();
  }, [client]);

  return statuses;
}
