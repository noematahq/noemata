# Workload — data reference

`k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/workloads/{K8sWorkloadKind}/{K8sWorkloadName}` shows one Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob.

## Identity

- The route params are `K8sWorkloadKind` and `K8sWorkloadName`. Two workloads of different kinds with the same name are different routes.
- `K8sWorkloadKind`, `K8sWorkloadName` and `K8sWorkloadUid` derive from the `k8s.<kind>.name` and `k8s.<kind>.uid` resource attributes with the precedence Deployment, StatefulSet, DaemonSet, CronJob, Job, ReplicaSet. On a pod row they name the owning workload; on a workload-level row they name the row's own kind. `K8s<Kind>Name` and `K8s<Kind>Uid` remain available for each kind.
- `k8s_workloads` keys its series on `K8sWorkloadUid`. This requires `k8sattributes` processors that extract every kind's name and UID onto pod rows; the processor derives Deployment, StatefulSet, DaemonSet and CronJob UIDs from the pod's `ownerReferences` and needs informers for ReplicaSets, Jobs and nodes only.

## Sources

The page reads these tables:

| Table                      | Receiver         | Reads                                                                                                                                                                                              |
| -------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k8s_workloads`            | cluster receiver | `WorkloadDesired` and `WorkloadAvailable`: the kind's own metric (`k8s.deployment.desired`, `k8s.statefulset.desired_pods`, `k8s.daemonset.desired_scheduled_nodes`) and its available counterpart |
| `k8s_jobs`                 | cluster receiver | `JobActivePods`, `JobSuccessfulPods`, `JobFailedPods`, `JobDesiredSuccessfulPods` and `JobMaxParallelPods` on the Job arm                                                                          |
| `k8s_cronjobs`             | cluster receiver | `CronJobActiveJobs` on the CronJob arm                                                                                                                                                             |
| `k8s_workload_pod_phase`   | cluster receiver | pod phases of the workload's pods, declared on the frame over `k8s_pod_phase`                                                                                                                      |
| `owned_pod_phase`          | cluster receiver | `k8s_pod_phase` rows whose `K8sCronJobName` or `K8sJobName` equals the route's workload name, declared on the frame with route scoping disabled (below)                                            |
| `k8s_container_restarts`   | cluster receiver | restarts per bucket by pod, declared on the frame as a `counter` over `k8s_container_status`                                                                                                       |
| `owned_container_restarts` | cluster receiver | the same counter over the pods `owned_pod_phase` matches                                                                                                                                           |
| `k8s_pod_usage`            | kubeletstats     | CPU and memory by pod, the pod count and `K8sPodAppName`; kubeletstats rows carry the owning workload's name and UID                                                                               |
| `workload_flows`           | OBI              | `network_flows` rows with the workload's namespace, kind and name on either end, declared on the frame with `disable_auto_scope`; Network peers                                                    |
| `workload_tcp`             | OBI              | `tcp_connections` rows with the workload on either end, declared the same way; the opened and failed connection charts of the `tcp_connection_failures` guide                                      |

The route scope matches every table on `K8sWorkloadKind` and `K8sWorkloadName`. A pod created by a CronJob resolves to the CronJob, so the scope excludes that pod from its Job page. `owned_pod_phase` and `owned_container_restarts` disable route scoping and match Job and CronJob pods by `K8sJobName` or `K8sCronJobName`, while retaining the cluster and namespace filters.

Job metrics identify the Job but do not identify its owning CronJob. The CronJob's Runs table therefore uses pod samples, which identify both names.

The frame’s `k8s_object_events` table includes events for the workload and related ReplicaSets, Jobs, and pods. It disables automatic route scoping because event rows identify objects through `ObjectKind`, `ObjectName`, and `ObjectNamespace`. The table includes Deployment `ScalingReplicaSet`, DaemonSet `SuccessfulCreate` and `SuccessfulDelete`, CronJob `SuccessfulCreate` and `SawCompletedJob`, and Job `SuccessfulCreate` and `Completed` events. Both the rail’s Events row and the Events table read this view. The Services running here table groups traces by `ServiceName` when `K8sWorkloadKind` and `K8sWorkloadName` identify the workload.

## Page

The page shows the `k8s_entity_detections` rail beside a facts panel whose columns depend on `K8sWorkloadKind`. The rail also matches pod subjects using `subject_pattern`. The page then shows one of three workload views, followed by Services running here, Network peers and the Events table (`k8s/events.templates.json#/block/object_events`). Services running here lists the service link, pod and span counts, requests, entry error rate, entry p95, and last seen. Network peers (`k8s/network.templates.json#/block/workload_peers_section`) lists the workloads this one exchanged bytes with in the window from OBI's `workload_flows`, most bytes first: the peer as a link to its workload or node page, its kind, Callee when this workload opened the connections or Caller when the peer did, the peer's share of all bytes this workload exchanged as a bar, and the bytes sent and received. The section is absent when `workload_flows` has no rows. The Events table lists type, reason, kind, object link, recurrence count, and message, newest first. The workload views are:

- **Deployment, StatefulSet, DaemonSet and ReplicaSet:** facts (kind badge, desired, available, pods seen, namespace, and the OTel service from `K8sPodAppName`, linking to the service page), then the panels of `workload.templates.json`: `workload_replicas` (available against desired), `workload_restarts` (restarts per bucket by pod), `workload_cpu_by_pod` and `workload_memory_by_pod` (faceted beyond five pods), and `workload_pods` (the Pods table from kubeletstats; a row opens the pod). Rule guides reuse these five templates. The restart chart reads `@expr/timeseries_query` from the page context through `@expr/get`, the pattern the pod page uses.
- **CronJob:** facts (kind, active jobs from `k8s_cronjobs`, and runs, succeeded, failed and running counts from the Runs rows), `cronjob_runs` (one row per Job from `owned_pod_phase`: the highest pod phase, pod count, node, first pod start and last sample; a row opens the Job route) and `job_pods`.
- **Job:** facts (kind, active, succeeded and failed pods, the completions target and parallelism from `k8s_jobs`, pods seen, and the owning CronJob from the pods' `K8sCronJobName`, linking to the CronJob route) and `job_pods`.

`job_pods` lists pods reported by the cluster receiver during the window, newest first, with phase, node, start time, last sample time, restarts, and last exit. On `job_pods` and `workload_pods`, Last exit comes from the latest non-empty `k8s.container.status.last_terminated_reason` among the pod's containers. The badge is red for `OOMKilled`, amber for `Error`, grey for `Completed`, and a dash when no container has terminated. The cluster receiver continues to report a finished pod until `ttlSecondsAfterFinished` removes it. Kubeletstats does not sample finished pods, so Job arms have no usage data for them.

## Detections

Rules that group by `K8sClusterName`, `K8sNamespaceName`, `K8sWorkloadKind` and `K8sWorkloadName` observe this page: `replicas_below_desired`, `workload_scaled`, `new_workload`, `image_changed`, `idle_workload`, `single_replica_deployment` (shipped disabled), the OBI rules `new_network_peer` and `tcp_connection_failures`, which name the client workload with those columns and the server in `network.peer.*`, and the kind-specific rules `daemonset_missing_pods`, `statefulset_mismatch` and `job_failed`, which output the kind as a literal and the kind's name as `K8sWorkloadName`.

## Limits

- The desired and available facts and the replicas chart read `k8s_workloads` with `K8sWorkloadKind != 'ReplicaSet'`, so they fill for Deployments, StatefulSets and DaemonSets. A ReplicaSet route shows the pods, restarts and usage panels with empty replica facts.
- A CronJob run's phase is the highest phase code among its pods, so a run reads Failed when any pod failed, and Running while any pod is Pending or Running.
- A Job that ran before the window, or whose pods the Job's `ttlSecondsAfterFinished` removed, has no pod rows and no run row; `k8s_jobs` still carries the Job's counts while the Job object exists.
- The cluster page's Workloads table and the namespace page's Workloads table read `k8s_workloads`, so Jobs and CronJobs appear in neither listing; their routes are reached from the pod page's workload link and from detections.
- Spans carry `k8s.deployment.name` but no StatefulSet or DaemonSet name, so span-side workload joins go through the pod.
