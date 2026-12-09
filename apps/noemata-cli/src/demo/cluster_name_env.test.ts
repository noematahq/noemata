import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { parseManifest } from '@noemata/demo/manifests.ts';
import { setClusterNameEnv, type Workload } from './cluster_name_env.ts';
import { demoPackagePaths } from './package_dir.ts';

/** The `K8S_CLUSTER_NAME` values of every container in `manifest`. */
function clusterNameValues(manifest: string): string[] {
  return (parseManifest(manifest) as Workload[]).flatMap((object) =>
    (object.spec?.template?.spec?.containers ?? []).flatMap((container) =>
      (container.env ?? [])
        .filter((entry) => entry.name === 'K8S_CLUSTER_NAME')
        .map((entry) => entry.value ?? ''),
    ),
  );
}

it('sets the shop collector cluster name and preserves the manifest document count', async () => {
  const shop = await readFile(demoPackagePaths().shopManifest('standard'), 'utf8');
  expect(clusterNameValues(shop)).toEqual(['noemata-demo']);
  const named = setClusterNameEnv(shop, 'noemata-demo-0a1b2c3d');
  expect(clusterNameValues(named)).toEqual(['noemata-demo-0a1b2c3d']);
  expect(parseManifest(named)).toHaveLength(parseManifest(shop).length);
});
