# Namespace — data reference

`k8s/{K8sClusterName}/namespaces` lists namespaces and `k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}` shows one namespace's workloads, pods and usage.

## Identity

- `K8sNamespaceName` is `k8s.namespace.name`. Kubernetes semconv defines no namespace UID; the cluster receiver stamps `k8s.namespace.uid` on `k8s.namespace.phase` rows only, and the views expose no scalar for it.
- The frame's `scope.where` is `ResourceAttributes['k8s.namespace.name'] = {K8sNamespaceName:String}` beside the `K8sNamespaceName` param. On `logs`, `K8sNamespaceName` reads a materialized column without an index, and the explicit map lookup lets the text index on `mapValues(ResourceAttributes)` narrow log reads.
- Kubernetes events carry the namespace as a log attribute, not a resource attribute, so `K8sNamespaceName` is empty on every `k8s_events` row. Group events by `ObjectNamespace`.

## Sources

The pages read these tables:

| Table                    | Receiver         | Reads                                                                                                                                                                                                                                 |
| ------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k8s_pod_phase`          | cluster receiver | pod counts and the `N running · N pending · N failed` split                                                                                                                                                                           |
| `k8s_workloads`          | cluster receiver | workload counts, desired and available replicas                                                                                                                                                                                       |
| `k8s_container_status`   | cluster receiver | the summed requests and limits drawn as dashed rules                                                                                                                                                                                  |
| `k8s_container_restarts` | cluster receiver | the in-window increase of `k8s.container.restarts`, declared on the frame as a `counter`                                                                                                                                              |
| `k8s_pod_usage`          | kubeletstats     | CPU and memory summed over the namespace's pods, by workload                                                                                                                                                                          |
| `entry_requests`         | OTLP traces      | the OTel services whose pods run in the namespace, with pod counts (Services running here)                                                                                                                                            |
| `cluster_node_status`    | cluster receiver | `k8s_node_status` for the whole cluster, declared on the frame with `disable_auto_scope`; node `CloudProvider`, `HostType`, and `CloudRegion` values price the cost card, and node `CloudProvider` values select the cross-zone price |
| `k8s_object_events`      | events receiver  | `k8s_events` with `ObjectNamespace` equal to the namespace, declared on the frame with `disable_auto_scope`; the rail's Events row and the `events` section                                                                           |
| `cloud_pricing.arrow`    | pack file        | the on-demand compute price per vCPU-hour by provider, region, and family, joined in memory, and the inter-zone transfer price per GiB by provider                                                                                    |
| `workload_flows`         | OBI              | `network_flows` rows with the namespace on either end, declared on the frame with `disable_auto_scope`; the Network graph                                                                                                             |

Rule guides also read `k8s_resource_quota` (`QuotaUsed` and `QuotaHardLimit` per quota and resource) through the `namespace_quotas` cell of `k8s/guides.templates.json`. `k8s_namespaces` carries `NamespaceActive` from `k8s.namespace.phase`; no page reads it yet.

## Pages

- **`namespaces`:** one table: namespace, workload count, pod count with the phase split beneath, open alerts (tinted red above zero), restarts in the window beside restarts-per-bucket bars, CPU and memory summed over the namespace's pods. Namespaces with open alerts sort first, then the most pods. A row opens the namespace.
- **The namespace page** takes a Node filter and has three sections, built from `namespace.templates.json`:
  - `overview` (`namespace_kpis`, then `k8s/network.templates.json#/block/workload_graph_section`, `namespace_cost`, `namespace_activity`, `namespace_usage`, `namespace_workloads`): shows the detections rail, namespace stats, Network graph, cost row, restarts and pod phases, CPU and memory by workload, then Workloads beside Containers that restarted. The graph includes workloads with this namespace on either endpoint and peers in other namespaces, in one box per namespace. When a flow carries a zone, three stats above the graph show cross-zone bytes, their share of the namespace's workload bytes, and their cost per day. The daily cost uses the network price for the provider most cluster nodes report. The stat shows no cost when nodes report no `cloud.provider` or the pricing table has no rate for that provider; its empty text gives the reason. Each vertex shows a language or kind icon and an alert stripe; selecting it opens a drawer with the workload link and peers. The graph is absent when `workload_flows` has no rows. OBI rows have no `k8s.node.name` resource attribute, so selecting a Node filter empties the graph.
  - `pods` (`namespace_pods`): the Pods table (pod, workload and node as link columns, phase, CPU, memory, memory against limit tinted, restarts, started, open alerts for the pod and its containers) and Services running here (OTel service name and pod count; a row opens the service page).
  - `events`: The Events table (`k8s/events.templates.json#/block/object_events`; a row opens the reason guide drawer) lists the object's Kubernetes events latest first: type (Warning or Normal), reason, kind, the object as a link to its page when it has one, recurrence count and message.

**Cost.** `namespace_cost` prices CPU per day from each container's latest CPU request and the summed average kubelet CPU usage (`PodCpuUsageAvg`); over-provisioning is the difference clamped at zero. The node price comes from `compute_prices` for the most common `CloudProvider`, `HostType`, and `CloudRegion` in `k8s.node.allocatable_cpu` rows through `cluster_node_status`. Each price includes the memory of its family, such as 4 GiB per vCPU for `e2-standard` and 8 GiB for `e2-highmem`, so requested cores include that memory in the cost; memory requests are not priced separately. When the table has no price for that node type, the four stats show no value and name the reason. The row uses average CPU usage over the window, while the weekly rightsizing report uses each container's p95 usage.

## Detections

Rules that group by `K8sClusterName` and `K8sNamespaceName` and by no further route param observe this page: `quota_near_limit`, `new_namespace`, and the seven rightsizing recommendations that derive the workload name in SQL without its kind (`pod_cpu_request_oversized`, `pod_memory_request_oversized`, `pod_memory_request_undersized`, `pod_cpu_request_undersized`, `container_no_memory_limit`, `container_no_requests`, `image_tag_latest`). The rightsizing rules move to the workload page once their SQL selects `K8sWorkloadKind` beside `K8sWorkloadName`.

## Limits

- Restart figures are the in-window increase of a cumulative counter (`WindowRestartCount`); the lifetime value is a separate column.
- Services running here lists OTel services, not Kubernetes Services. The Kubernetes Service stream carries no pod selector, so the page cannot map a Kubernetes Service to its pods.
- The quota stream has rows only in namespaces with a ResourceQuota.
