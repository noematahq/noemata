import { counted } from '@noemata/std/counted.ts';
import type { DemoKubectl } from './kubectl.ts';

/** Pod readiness, unfinished image pulls, and container errors in one namespace. */
export interface NamespaceProgress {
  readonly pods: number;
  /** Pods that are ready, or that ran to completion. */
  readonly ready: number;
  /** Images with a `Pulling` event and no `Pulled` event, by repository name and tag. */
  readonly pulling: readonly string[];
  /** `<pod>: <reason>` for each container waiting on a listed problem reason. */
  readonly problems: readonly string[];
}

/** Container waiting reasons that may require user action. */
const PROBLEM_REASONS = new Set([
  'CrashLoopBackOff',
  'CreateContainerConfigError',
  'ErrImagePull',
  'ImagePullBackOff',
  'InvalidImageName',
]);

interface PodList {
  readonly items: readonly {
    readonly metadata: { readonly name: string };
    readonly status: {
      readonly phase?: string;
      readonly conditions?: readonly { readonly type: string; readonly status: string }[];
      readonly initContainerStatuses?: readonly ContainerStatus[];
      readonly containerStatuses?: readonly ContainerStatus[];
    };
  }[];
}

interface ContainerStatus {
  readonly state?: { readonly waiting?: { readonly reason?: string } };
}

interface EventList {
  readonly items: readonly { readonly reason?: string; readonly message?: string }[];
}

/** Reads pod and event data from `namespace`. */
export async function namespaceProgress(
  kubectl: DemoKubectl,
  namespace: string,
): Promise<NamespaceProgress> {
  const [pods, events] = await Promise.all([
    kubectl.capture(['get', 'pods', '-n', namespace, '-o', 'json']),
    kubectl.capture(['get', 'events', '-n', namespace, '-o', 'json']),
  ]);
  return summarizeNamespace(JSON.parse(pods) as PodList, JSON.parse(events) as EventList);
}

/** Counts ready pods and lists images with a `Pulling` event and no `Pulled` event. */
export function summarizeNamespace(pods: PodList, events: EventList): NamespaceProgress {
  const ready = pods.items.filter(
    ({ status }) =>
      status.phase === 'Succeeded' ||
      (status.conditions ?? []).some(({ type, status }) => type === 'Ready' && status === 'True'),
  ).length;
  const problems = pods.items.flatMap(({ metadata, status }) => {
    const reasons = [...(status.initContainerStatuses ?? []), ...(status.containerStatuses ?? [])]
      .map(({ state }) => state?.waiting?.reason)
      .filter((reason): reason is string => reason !== undefined && PROBLEM_REASONS.has(reason));
    return [...new Set(reasons)].map((reason) => `${metadata.name}: ${reason}`);
  });
  const started = new Set<string>();
  const pulled = new Set<string>();
  for (const { reason, message } of events.items) {
    const image = message?.match(/image "([^"]+)"/)?.[1];
    if (image === undefined) {
      continue;
    }
    if (reason === 'Pulling') {
      started.add(image);
    } else if (reason === 'Pulled') {
      pulled.add(image);
    }
  }
  const pulling = [...started]
    .filter((image) => !pulled.has(image))
    .map(imageName)
    .sort();
  return { pods: pods.items.length, ready, pulling, problems };
}

/** Returns the final path segment of an image reference, such as `demo:1.0`. */
function imageName(image: string): string {
  return image.slice(image.lastIndexOf('/') + 1);
}

/** Maximum number of image names shown in {@link describeNamespaceProgress}. */
const NAMED_IMAGES = 2;

/**
 * Reports ready pods and, when present, container errors or unfinished image pulls.
 */
export function describeNamespaceProgress(progress: NamespaceProgress): string {
  const pods = `${progress.ready} of ${counted(progress.pods, 'pod')} ready`;
  if (progress.problems.length > 0) {
    return `${pods}; ${progress.problems.join(', ')}`;
  }
  if (progress.pulling.length > 0) {
    const named = progress.pulling.slice(0, NAMED_IMAGES).join(', ');
    const more = progress.pulling.length - NAMED_IMAGES;
    return `${pods}; pulling ${named}${more > 0 ? ` and ${more} more` : ''}`;
  }
  return pods;
}
