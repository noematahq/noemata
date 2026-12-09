import { hashFileContents } from '@noemata/cwd/file_system';
import type { KeeperMapCoordinator } from '../keeper_map_coordinator.ts';

const KEY_COUNT = 3000;

/** Expected result when every coordinator call covers all test keys. */
export const WIDE_COORDINATOR_CALLS = {
  created: KEY_COUNT,
  replaced: KEY_COUNT,
  current: true,
  read: KEY_COUNT,
  claimed: KEY_COUNT,
  unclaimed: 0,
};

/**
 * Runs coordinator operations over more keys than one array parameter holds.
 * Returns the number of keys created, replaced, read, claimed, and unclaimed.
 */
export async function runWideCoordinatorCalls(
  coordinator: KeeperMapCoordinator,
  signal: AbortSignal | null,
): Promise<typeof WIDE_COORDINATOR_CALLS> {
  const keys = Array.from(
    { length: KEY_COUNT },
    (unused, index) => `@frames/@pack/detections/rules/rule-${index}/.shared/schedule.json`,
  );
  const value = (key: string, revision: number) => JSON.stringify({ key, revision });
  const claims = keys.map((key) => ({ key, value: 'holder' }));

  const created = await coordinator.compareAndSwap(
    keys.map((key) => ({ key, expectedHash: null, value: value(key, 0) })),
    signal,
  );
  const replaced = await coordinator.compareAndSwap(
    keys.map((key) => ({
      key,
      expectedHash: hashFileContents({ string: value(key, 0) }),
      value: value(key, 1),
    })),
    signal,
  );
  const values = await coordinator.readValues(keys, signal);
  await coordinator.claimMany(claims, { ttlMs: 60_000, signal });
  const claimed = await coordinator.read(keys, signal);
  await coordinator.unclaimMany(claims, signal);

  return {
    created: created.size,
    replaced: replaced.size,
    current: [...values].every(([key, stored]) => stored === value(key, 1)),
    read: values.size,
    claimed: claimed.size,
    unclaimed: (await coordinator.read(keys, signal)).size,
  };
}
