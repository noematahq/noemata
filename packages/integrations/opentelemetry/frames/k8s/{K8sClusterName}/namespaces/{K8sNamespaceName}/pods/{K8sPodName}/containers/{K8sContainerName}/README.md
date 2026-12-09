# Container — data reference

`k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/pods/{K8sPodName}/containers/{K8sContainerName}` shows one container of one pod: its state, usage against request and limit, restarts, status reasons, stdout and stderr, and events.

## Identity

- `K8sContainerName` is `k8s.container.name`; the frame's `scope.where` repeats it as `ResourceAttributes['k8s.container.name'] = {K8sContainerName:String}` so the text index narrows log reads. The route inherits the cluster, namespace and pod parameters.
- A container has no UID in semconv. `ContainerId` (`container.id`) changes on every restart, so the container streams key series by `(K8sPodUid, K8sContainerName)`.
- The cluster receiver's container rows carry `K8sNodeName`, `K8sWorkloadKind`, `K8sWorkloadName`, `ContainerImageName`, `ContainerImageTag` and `K8sContainerLastTerminatedReason` (verified on `k8s.container.restarts` rows of the demo pod `accounting-7c9bccbc66-mnjmc`).

## Sources

The page reads these tables:

| Table                    | Receiver         | Reads                                                                                                                                                                                                                    |
| ------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `k8s_container_status`   | cluster receiver | `ContainerReady`, `ContainerRestartCount`, requests and limits, the image, and `K8sContainerLastTerminatedReason` for the Last exit badge                                                                                |
| `k8s_container_restarts` | cluster receiver | the in-window increase of `k8s.container.restarts`, declared on the frame as a `counter` over `k8s_container_status`                                                                                                     |
| `container_usage`        | kubeletstats     | `ContainerCpuUsage` and `ContainerMemoryWorkingSet`, declared on the frame over `metrics_gauge` with the identity `(K8sPodUid, K8sContainerName, MetricName)`                                                            |
| `metrics_sum`            | cluster receiver | the latest `k8s.container.status.state` with `Value = 1` for the State badge                                                                                                                                             |
| `k8s_container_state`    | cluster receiver | `ContainerStatusActive` by `K8sContainerStatusReason` for the Waiting and terminated reasons chart                                                                                                                       |
| `container_logs`         | file_log         | the container's stdout and stderr lines, with `LogStream` and `ContainerLogPath`                                                                                                                                         |
| `k8s_object_events`      | events receiver  | `k8s_events` with `ObjectKind = 'Pod'`, the pod's name and namespace, and `ObjectFieldPath = 'spec.containers{<name>}'`, declared on the frame with `disable_auto_scope`; the rail's Events row and the `events` section |

Every panel over a `k8s_*` stream pins `ServiceName = ''`. The `container_logs` and `metrics_sum` reads are scoped by the route's `K8sContainerName` comparison.

## Page

The page shows the container state and last-exit badges, readiness, image, links to the pod, workload, and node, and lifetime restarts. It has three sections:

- `overview` (`container_overview`): the rail, CPU and memory usage against the container's request and limit with dashed rules, restarts per bucket, and the buckets in which the cluster receiver reported a status reason (CrashLoopBackOff, ImagePullBackOff, OOMKilled, Error, Completed, ContainerCreating).
- `logs` (`container_logs`): lines per bucket by stream, then the newest 500 lines with a stream badge; a row opens a drawer with the full line and the file it was read from.
- `events` (`k8s/events.templates.json#/block/object_events`): the container's Kubernetes events latest first.

A row in the pod page’s Containers table opens the corresponding container page.

## Detections

Rules that group by `K8sClusterName`, `K8sNamespaceName`, `K8sPodName` and `K8sContainerName` observe this page: `container_crash_looping`, `container_stuck_waiting`, `container_oom_killed`, `pod_crash_looping` and `pod_cpu_limit_saturated`. The pod page's rail shows them as well, because its subject match includes every route beneath the pod.

## Limits

- **A healthy running container reports no status reason.** `k8s.container.status.reason` rows exist only while the container waits or has terminated, so the reasons chart is empty while the container runs normally.
- **`OOMKilled` as a last exit persists** until the container is recreated; the badge reads the latest `k8s.container.status.last_terminated_reason`, not the window.
- **A container with no request or limit has no sample**, so the charts draw no rule for it. The `otel-demo-v3` containers declare no CPU request or limit.
- **`container_logs` needs the `file_log` receiver** on the node agent. The service's own OTLP log records carry no `k8s.container.name` (0 of 76.5 k `app_logs` rows over 2 h), so the page does not show them.
- **Container-scoped events need `k8s.object.fieldpath`.** The events receiver sets it only on container events (`Pulled`, `Created`, `Started`, `Killing`, `Unhealthy`, `BackOff`); pod-level events such as `FailedScheduling` stay on the pod page.
