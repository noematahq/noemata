import {
  ATTR_K8S_NAMESPACE_NAME,
  ATTR_K8S_NODE_NAME,
  ATTR_K8S_POD_NAME,
} from '../shared/semconv.ts';

/** Downward-API environment variables, keyed to the resource attribute each one sets. */
const K8S_RESOURCE_ENV: Record<string, string> = {
  K8S_POD_NAME: ATTR_K8S_POD_NAME,
  K8S_NAMESPACE_NAME: ATTR_K8S_NAMESPACE_NAME,
  K8S_NODE_NAME: ATTR_K8S_NODE_NAME,
};

/**
 * Kubernetes identity for the server resource, read from `K8S_POD_NAME`,
 * `K8S_NAMESPACE_NAME` and `K8S_NODE_NAME` when the pod spec sets them from the
 * downward API. Unset or empty variables contribute nothing.
 */
export function readK8sResourceAttributes(env: NodeJS.ProcessEnv): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const [variable, attribute] of Object.entries(K8S_RESOURCE_ENV)) {
    const value = env[variable];
    if (value) {
      attributes[attribute] = value;
    }
  }
  return attributes;
}
