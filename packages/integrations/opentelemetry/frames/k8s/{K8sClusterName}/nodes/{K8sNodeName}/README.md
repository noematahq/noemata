# Node — data reference

`k8s/{K8sClusterName}/nodes/{K8sNodeName}` shows one node's conditions, capacity, versions and pods. The frame imports `@opentelemetry/views/hosts` beside `@opentelemetry/views/combined`, so the host measures are available on this route.

## Identity

- `K8sNodeName` is `k8s.node.name`. With `K8sClusterName` it is the identity of `k8s_node_status` and `k8s_node_usage` series.
- `K8sNodeUid` is `k8s.node.uid`. The cluster receiver sets it on node rows and the node agent's `resourcedetection` (`k8s_api` with `node_from_env_var`) sets it on pod and container rows (verified: every node, pod and container row in 30 minutes).
- `HostName` is `k8s.node.name` when set, so the node's host page is `hosts/{K8sNodeName}`. The page links there as "System metrics".

## Sources

| Table               | Receiver         | Reads                                                                                                                                                                                                                                                                          |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `k8s_node_status`   | cluster receiver | `NodeConditionReady`, `NodeDiskPressure`, `NodeMemoryPressure`, `NodePidPressure`, `NodeAllocatableCpu`, `NodeAllocatableMemory`, `NodeAllocatablePods`; the resource attributes `k8s.kubelet.version`, `container.runtime` (with its version), `os.description` and `os.type` |
| `k8s_node_usage`    | kubeletstats     | `NodeCpuUsage`, `NodeMemoryWorkingSet`, `NodeMemoryAvailable`, `NodeFsUsage`, `NodeFsCapacity`                                                                                                                                                                                 |
| `k8s_pod_usage`     | kubeletstats     | `PodCpuUsage` and `PodMemoryWorkingSet` of the pods scheduled on the node                                                                                                                                                                                                      |
| `k8s_object_events` | events receiver  | `k8s_events` with `ObjectKind = 'Node'` and the node's name, declared on the frame with `disable_auto_scope`; the demo's last 24 hours held 12, all `OOMKilling` warnings                                                                                                      |

## Page

- **Facts:** two six-row panels in a column on the right of the page, beside the rail, the Pods table and the Events table: Node (Ready, disk, memory and PID pressure, pod capacity, UID) and Capacity and platform (allocatable CPU and memory, kubelet version, container runtime, OS description, the host link), each read as `anyIf(X, X != '')` over `k8s_node_status`.
- **Host link:** "System metrics" opens `hosts/{HostName}` with the node name, where the hostmetrics sections (CPU, memory, disk, network, processes) live.
- **Events:** The Events table (`k8s/events.templates.json#/block/object_events`) lists the object's Kubernetes events latest first: type (Warning or Normal), reason, kind, the object as a link to its page when it has one, recurrence count and message. Node events come from the kubelet, so `OOMKilling` names the killed process and its container. A row opens the reason guide; `kubernetes_warning_events` alerts on each warning reason per node.
- **Pods on this node:** `k8s_pod_usage` rows with `MetricName IN ('k8s.pod.cpu.usage', 'k8s.pod.memory.working_set')`, grouped by namespace, pod, workload kind and name, with CPU in cores, working-set memory and the pod's open alerts (its containers included) from `k8s/alerts.templates.json#/expr/object_alerts`, joined as a deferred column by namespace and pod. A row opens the pod.

## Detections

Rules that group by `K8sClusterName` and `K8sNodeName` observe this page: `node_not_ready`, `node_pressure`, `node_left`, `new_node`, `node_disk_forecast`, `node_underutilized`, `node_requests_near_allocatable`, `node_pods_near_capacity` and `node_memory_available_low`. Their guides use the `node_events`, `node_memory` and `node_filesystem` cells of `k8s/guides.templates.json`.

## Limits

- The node page shows no usage series of its own. `NodeCpuUsage` and the other `k8s_node_usage` levels render on the host page's overview.
- The Pods table reads kubeletstats, so a pod the cluster receiver knows but the node agent has not yet reported is absent.
- A node without `k8s.node.uid` (a collector without the `k8s_api` detector) renders an empty UID fact; the route and the tables work from the name.
