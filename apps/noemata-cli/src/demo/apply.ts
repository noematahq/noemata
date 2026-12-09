import { readFile } from 'node:fs/promises';
import { EXPORTER_TABLES } from '@noemata/demo/exporter_tables.ts';
import type { DemoProfileName } from '@noemata/demo/profiles.ts';
import { withDeadline } from '@noemata/std/abort.ts';
import { pollUntil } from '../services/process/readiness.ts';
import { PLATFORM_NAMESPACE, SHOP_NAMESPACE } from './cluster.ts';
import { setClusterNameEnv } from './cluster_name_env.ts';
import { type DemoClickHouseEndpoint, queryDemoClickHouse } from './demo_clickhouse.ts';
import { ClickHouseUnreachableError, MissingTelemetryTablesError } from './demo_errors.ts';
import {
  type RemoteClickHouseTarget,
  remotePlatformManifest,
  remoteShopManifest,
} from './remote_manifests.ts';
import type { DemoKubectl } from './kubectl.ts';
import type { DemoPackagePaths } from './package_dir.ts';

/**
 * Applies the platform overlay (ClickHouse and the collectors) with the
 * collectors' `K8S_CLUSTER_NAME` set to `clusterName`. With a `remote`
 * ClickHouse, the overlay runs no ClickHouse and the collectors write to
 * `remote` (see {@link remotePlatformManifest}). Returns the overlay as
 * kustomize renders it, without waiting for the pods.
 */
export async function applyPlatform(
  kubectl: DemoKubectl,
  pkg: DemoPackagePaths,
  clusterName: string,
  remote: RemoteClickHouseTarget | null,
): Promise<string> {
  const [, platform] = await Promise.all([
    kubectl.ensureNamespace(PLATFORM_NAMESPACE),
    kubectl.capture(['kustomize', pkg.localOverlay]),
  ]);
  const manifest = remote === null ? platform : remotePlatformManifest(platform, remote);
  await kubectl.run(['apply', '-f', '-'], setClusterNameEnv(manifest, clusterName));
  return platform;
}

/**
 * Applies the shop manifest of `profile` with the collectors'
 * `K8S_CLUSTER_NAME` set to `clusterName`, and with the shop collector writing
 * to a `remote` ClickHouse when set. Returns without waiting for the pods. The
 * profile must match the recorded profile because applying a different
 * profile leaves omitted shop components running.
 *
 * Uses server-side apply because the full profile's `agent-fixtures` ConfigMap
 * exceeds the 256 KiB limit for the client-side
 * `last-applied-configuration` annotation.
 */
export async function applyShop(
  kubectl: DemoKubectl,
  pkg: DemoPackagePaths,
  profile: DemoProfileName,
  clusterName: string,
  remote: RemoteClickHouseTarget | null,
): Promise<void> {
  const [, shop] = await Promise.all([
    kubectl.ensureNamespace(SHOP_NAMESPACE),
    readFile(pkg.shopManifest(profile), 'utf8'),
  ]);
  const manifest = remote === null ? shop : remoteShopManifest(shop, remote);
  await kubectl.run(
    ['apply', '--server-side', '--force-conflicts', '-n', SHOP_NAMESPACE, '-f', '-'],
    setClusterNameEnv(manifest, clusterName),
  );
}

/** Interval between checks of ClickHouse and its tables. */
const POLL_INTERVAL_MS = 2_000;

/**
 * Checks `check` every {@link POLL_INTERVAL_MS} and calls `onPending` after
 * each failed check. Returns `false` on timeout or abort.
 */
function pollWithProgress(
  check: () => Promise<boolean>,
  timeoutMs: number,
  signal: AbortSignal,
  onPending: () => Promise<void>,
): Promise<boolean> {
  return pollUntil(
    async () => {
      if (await check()) {
        return true;
      }
      await onPending();
      return false;
    },
    timeoutMs,
    POLL_INTERVAL_MS,
    signal,
  );
}

/**
 * How long the tables may take to appear after the deployment was prepared.
 * The publication that creates them has finished by then.
 */
const TELEMETRY_TABLES_TIMEOUT_MS = 30_000;

/**
 * Waits until every table in {@link EXPORTER_TABLES} exists in `endpoint`'s
 * database. The deployment's first publication creates the tables, so call
 * this after preparing the deployment. Throws {@link MissingTelemetryTablesError}
 * when the timeout expires.
 */
export async function waitForTelemetryTables(
  endpoint: DemoClickHouseEndpoint,
  signal: AbortSignal,
  onPending: () => Promise<void>,
): Promise<void> {
  let missing: readonly string[] = EXPORTER_TABLES;
  const check = async () => {
    missing = await missingTelemetryTables(endpoint, signal);
    return missing.length === 0;
  };
  if (!(await pollWithProgress(check, TELEMETRY_TABLES_TIMEOUT_MS, signal, onPending))) {
    throw new MissingTelemetryTablesError(missing);
  }
}

async function missingTelemetryTables(
  endpoint: DemoClickHouseEndpoint,
  signal: AbortSignal,
): Promise<readonly string[]> {
  const query = `SELECT name FROM system.tables WHERE database = currentDatabase() AND name IN (${EXPORTER_TABLES.map((t) => `'${t}'`).join(', ')}) FORMAT TSV`;
  try {
    const present = new Set(
      (
        await withDeadline(signal, QUERY_TIMEOUT_MS, (deadline) =>
          queryDemoClickHouse(endpoint, query, deadline),
        )
      )
        .split('\n')
        .filter(Boolean),
    );
    return EXPORTER_TABLES.filter((table) => !present.has(table));
  } catch {
    // A refused connection, a timeout, or a query error counts as missing
    // tables until the deadline.
    signal.throwIfAborted();
    return EXPORTER_TABLES;
  }
}

/** How long one table check may take. */
const QUERY_TIMEOUT_MS = 5_000;

/**
 * How long ClickHouse may take to answer on its published port. A first start
 * pulls the ClickHouse image. When a stopped cluster resumes, its node
 * recreates pods about a minute later.
 */
const CLICKHOUSE_PING_TIMEOUT_MS = 10 * 60_000;

/**
 * Waits until the ClickHouse HTTP port the cluster publishes answers `/ping`.
 * Throws {@link ClickHouseUnreachableError} when the timeout expires.
 */
export async function waitForClickHousePing(
  port: number,
  signal: AbortSignal,
  onPending: () => Promise<void>,
): Promise<void> {
  const check = () => clickHousePings(port);
  if (!(await pollWithProgress(check, CLICKHOUSE_PING_TIMEOUT_MS, signal, onPending))) {
    throw new ClickHouseUnreachableError(port);
  }
}

async function clickHousePings(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/ping`, {
      signal: AbortSignal.timeout(2_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
