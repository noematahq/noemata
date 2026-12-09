import { stringify } from 'yaml';
import { type K8sObject, parseManifest } from '@noemata/demo/manifests.ts';

/** Environment variable used to set the `k8s.cluster.name` resource attribute. */
const CLUSTER_NAME_VARIABLE = 'K8S_CLUSTER_NAME';

/** A manifest object with a pod template, such as a Deployment or DaemonSet. */
export type Workload = K8sObject & {
  spec?: { template?: { spec?: { containers?: { env?: { name: string; value?: string }[] }[] } } };
};

/**
 * Sets `K8S_CLUSTER_NAME` to `clusterName` in each container that declares it.
 */
export function setClusterNameEnv(manifest: string, clusterName: string): string {
  if (!manifest.includes(CLUSTER_NAME_VARIABLE)) {
    return manifest;
  }
  return (parseManifest(manifest) as Workload[])
    .map((object) => {
      for (const container of object.spec?.template?.spec?.containers ?? []) {
        for (const entry of container.env ?? []) {
          if (entry.name === CLUSTER_NAME_VARIABLE) {
            entry.value = clusterName;
          }
        }
      }
      return stringify(object);
    })
    .join('---\n');
}
