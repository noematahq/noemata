# Cluster — data reference

`k8s` lists clusters and `k8s/{K8sClusterName}` shows one cluster's nodes, namespaces and workloads. Both read `@opentelemetry/views/combined`.

## Identity

- `K8sClusterName` is `k8s.cluster.name`, set by the collector's resource detection. The route param scopes every table on this page and every page beneath it.
- `K8sClusterUid` is `k8s.cluster.uid`, the UID of the `kube-system` namespace. The cluster receiver and the node agents set it on every `k8s.*` metric row in the demo (verified on 30 minutes of gauge rows: every row of every family carries both the name and the UID).

## Sources

| Table                 | Reads                                                                                   | Used for                                                                         |
| --------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `k8s_node_status`     | `k8s.node.condition_ready`, `k8s.node.allocatable_*`, pressure conditions               | the cluster list, node count, the Nodes table                                    |
| `k8s_pod_phase`       | `k8s.pod.phase`                                                                         | pod count per namespace                                                          |
| `k8s_workloads`       | the desired and available metric of each workload kind                                  | the Workloads table                                                              |
| `k8s_object_events`   | every `k8s_events` row of the cluster, declared on the frame with `disable_auto_scope`  | the rail's Events row, the Namespaces table's warning count and the Events table |
| `k8s_node_usage`      | `k8s.node.cpu.usage` and `k8s.node.memory.working_set` from kubeletstats                | the Nodes table's CPU and memory shares                                          |
| `k8s_pod_usage`       | `k8s.pod.cpu.usage` from kubeletstats                                                   | pods per node                                                                    |
| `pod_inventory`       | the infrastructure tab's pod expression over `k8s_pod_usage` and `k8s_container_status` | the Pods waffle                                                                  |
| `cluster_alerts`      | `alert_episodes` for every subject under the cluster (`k8s/alerts.templates.json`)      | the Active alerts waffle and the Alerts columns                                  |
| `workload_flows`      | `network_flows` (OBI `obi.network.flow.bytes`), declared on the frame                   | the Network graph                                                                |
| `cluster_node_status` | `k8s_node_status` for the cluster, declared on the frame with `disable_auto_scope`      | node `CloudProvider` values used to select the cross-zone price                  |
| `cloud_pricing.arrow` | pack file                                                                               | the inter-zone transfer price per GiB by provider                                |

## Pages

- **`k8s`:** the detections rail, the stat row of the infrastructure tab (`tabs/infrastructure.templates.json#/block/kpis`: nodes, namespaces, pods running, pods not running and container restarts across every cluster), then one row per cluster from `k8s_node_status` rows with `MetricName = 'k8s.node.condition_ready'`, with the UID as `anyIf(K8sClusterUid, K8sClusterUid != '')` and the node count as `uniq(K8sNodeName)`. A cluster appears when the cluster receiver reports at least one node under a non-empty cluster name. A row opens the cluster.
- **`k8s/{K8sClusterName}`:** two sections. `overview` shows the detections rail, cluster stats, Active alerts beside a pod usage waffle, Nodes beside Namespaces, Workloads, and the Network graph. The stats show nodes, namespaces, running and non-running pods, and container restarts against the previous period. The pod waffle has a CPU / memory switch (`?pods=`). Node rows show readiness, pressure conditions, pod usage against capacity, kubelet CPU and memory shares of allocatable, and open alerts; their sort score adds 100 for a not-ready node, 10 per pressure condition, and 1 per alert. Namespace rows show pod counts, warning events and alerts, sorted by alerts, non-running pods, warnings, then pod count. Workload rows show namespace, kind, desired and available replicas, and alerts on one line; the largest desired-minus-available deficit sorts first, followed by alert count. The Network section (`k8s/network.templates.json#/block/workload_graph_section`) shows cross-zone bytes, their share, and cost per day when flows carry zones, followed by a graph of workload or node endpoints that exchanged bytes in the window. The daily cost uses the network price for the cloud provider most nodes report (`CloudProvider` on `k8s.node.allocatable_cpu` rows through `cluster_node_status`). The stat label names the price and provider. The stat shows no cost when the nodes report no `cloud.provider` or the table has no network price for it, and its empty text gives that reason. Edges point from callers to callees. Workload vertices use `namespace/name`, sit in one box per namespace, and show a language or kind icon and an alert stripe. Selecting a vertex opens a drawer with its page link and peers. The graph is absent when `workload_flows` has no rows. The `events` section lists cluster events, newest first, with a reason guide in each row's drawer.

## Detections

`obi_node_silent` observes the cluster page. It groups by `K8sClusterName` and OBI instance address `ObiIp`; `ObiIp` has no route. Every other Kubernetes rule groups by a more specific name alongside `K8sClusterName`. The rail shows detections for every node, namespace, workload, pod, Service, autoscaler and claim in the cluster because the shared rail matches each subject's route prefix. The Active alerts waffle and Alerts columns read the same subjects through `cluster_alerts`.

## Limits

- A collector without resource detection writes an empty `k8s.cluster.name`. The cluster list filters `K8sClusterName != ''`, so such a deployment lists no cluster, and its objects have no route.
- The node count and the Nodes table read the cluster receiver. A cluster that runs `kubeletstats` without `k8sclusterreceiver` has usage rows but lists no nodes.
