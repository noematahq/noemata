import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DeploymentPlan } from '../deployment/deployment_plan.ts';
import type { DeploymentHistory } from '../deployment/deployment_history.ts';
import { withHash } from '../file_system/file_hash.ts';
import { SERVED_SCHEMA_VERSIONS } from '../deployment/deployment_schema_version.ts';
import { ALL_FILES } from './file_layer.ts';
import { PlannedDeploymentLayer } from './planned_deployment_layer.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

it('lists only the captured tree and batches retained hash reads in request order', async () => {
  const file = (path: string, string: string) => withHash({ path, contents: { string } });
  const retained = file('@frames/retained.md', 'Retained');
  const deleted = file('@frames/deleted.md', 'Deleted');
  const changed = file('@frames/changed.md', 'Captured');
  const initial = new DeploymentPlan({
    base: { deployment: 'test', revision: null, token: null, content: { entries: new Map() } },
    content: [retained, deleted],
    author: { name: 'test' },
    message: 'Initial',
    noemataVersion: null,
    schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
  });
  const plan = new DeploymentPlan({
    base: {
      deployment: 'test',
      revision: initial.revision,
      token: 'head',
      content: { entries: new Map(initial.tree().map((entry) => [entry.path, entry])) },
    },
    content: [{ path: retained.path, hash: retained.hash }, changed],
    author: { name: 'test' },
    message: 'Capture',
    noemataVersion: null,
    schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
  });
  const read = vi.fn<DeploymentHistory['read']>().mockResolvedValue([{ file: retained }]);
  const layer = new PlannedDeploymentLayer(plan, { read });
  const listing = await layer.list(ALL_FILES, null, lifetime.signal);
  expect(
    listing === 'unchanged'
      ? listing
      : { token: listing.token, paths: [...listing.tree.entries.keys()].sort() },
  ).toEqual({ token: plan.revision.id, paths: [changed.path, retained.path] });
  expect(await layer.list(ALL_FILES, plan.revision.id, lifetime.signal)).toBe('unchanged');
  const results = await layer.read(
    [
      { path: changed.path, hash: null },
      { path: retained.path, hash: retained.hash },
      { path: changed.path, hash: changed.hash },
      { path: deleted.path, hash: null },
    ],
    lifetime.signal,
  );
  expect(results.slice(0, 3)).toEqual([{ file: changed }, { file: retained }, { file: changed }]);
  expect(results[3]).toHaveProperty('error');
  expect(read).toHaveBeenCalledExactlyOnceWith(
    [{ path: retained.path, hash: retained.hash }],
    lifetime.signal,
  );
  lifetime.abort();
  await expect(layer.list(ALL_FILES, null, lifetime.signal)).rejects.toBe(lifetime.signal.reason);
});
