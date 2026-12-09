import { useEffect, useMemo } from 'react';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import { createBrowserDBChannel } from '@noemata/clickhouse/browser/browser_channel.ts';
import { createBrowserDBEngine } from '@noemata/clickhouse/browser/create_browser_db_engine.ts';
import { useClient } from '../client/use_client.ts';
import { useHTTPClient } from '../client/use_http_client.ts';
import { useLogger } from '../logger/use_logger.ts';
import { DBEngineReactContext } from './use_db_engine.ts';
import { getBrowserInMemoryRuntime } from './browser_worker_pool.ts';
import { httpResourceLedger } from './http_resource_ledger.ts';

/**
 * Provides a singleton {@link DBEngine}.
 *
 * The channel it runs on is this tab's — one client and one concurrency budget
 * for everything on the page — so it is owned here, at the root, and closed when
 * the deployment it was opened against changes.
 */
export function DBEngineProvider({
  deployment,
  children,
}: {
  deployment: AuthContextResponse['deployment'];
  children: React.ReactNode;
}) {
  const logger = useLogger();
  const http = useHTTPClient();
  const client = useClient();
  const channel = useMemo(
    () => createBrowserDBChannel(deployment, window.location.origin, http.fetch),
    [deployment, http],
  );
  useEffect(() => () => void channel.close(), [channel]);
  const ledger = useMemo(() => httpResourceLedger(client), [client]);
  const engine = useMemo(
    () => createBrowserDBEngine(channel, deployment, logger, ledger, getBrowserInMemoryRuntime()),
    [channel, ledger, deployment, logger],
  );
  return <DBEngineReactContext value={engine}>{children}</DBEngineReactContext>;
}
