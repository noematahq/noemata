# HorizontalPodAutoscaler — data reference

`k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/hpas/{K8sHpaName}` shows one autoscaler's replica bounds and its scale target.

## Identity

- `K8sHpaName` with the namespace and cluster is the route; `K8sHpaUid` (`k8s.hpa.uid`) is on every row.
- `K8sHpaTargetKind` and `K8sHpaTargetName` read `k8s.hpa.scaletargetref.kind` and `k8s.hpa.scaletargetref.name`, which must be enabled under the cluster receiver's `resource_attributes` (verified: on all 236 `k8s.hpa.*` rows in 30 minutes, with `k8s.hpa.scaletargetref.apiversion` beside them). They are the only link from an autoscaler to its workload.

## Sources

`k8s_hpa` (cluster receiver): `k8s.hpa.current_replicas`, `k8s.hpa.desired_replicas`, `k8s.hpa.min_replicas` and `k8s.hpa.max_replicas` as the levels `HpaCurrentReplicas`, `HpaDesiredReplicas`, `HpaMinReplicas` and `HpaMaxReplicas` (`combine` `max`). The `k8s_hpa` rollup entry stores them with `LastAt`.

The frame’s `k8s_object_events` table filters `k8s_events` to this object. It disables automatic route scoping because event rows identify objects through event columns. The rail’s Events row and the Events table read this view.

## Page

The detections rail and a Scale target table: one row per autoscaler with the target kind and name (`anyIf(K8sHpaTargetKind, K8sHpaTargetKind != '')`, so rows that predate the attribute do not split the target), current, desired, minimum and maximum replicas. The row opens the workload page with the target kind as `K8sWorkloadKind` and the target name as `K8sWorkloadName`. The Events table (`k8s/events.templates.json#/block/object_events`) lists the object's Kubernetes events latest first: type (Warning or Normal), reason, kind, the object as a link to its page when it has one, recurrence count and message. The autoscaler's events are the controller's `SuccessfulRescale` and `FailedGetResourceMetric` reasons.

## Detections

Rules that group by `K8sClusterName`, `K8sNamespaceName` and `K8sHpaName` observe this page: `hpa_at_max` (current over max above 99% for three runs), `hpa_bounds_changed` (a `value_change` on the min and max bounds) and `hpa_thrashing` (a window function over desired-replica changes, which reads raw rows). Their guides use the `hpa_replicas` cell of `k8s/guides.templates.json`.

## Limits

- The workload link works for a target kind the workload route serves (`Deployment`, `StatefulSet`, `ReplicaSet`); a custom-resource target opens a workload page with no rows.
- Without the `k8s.hpa.scaletargetref.*` receiver attributes the target columns are empty and the row has no link.
- The receiver reports no current metric value or utilization, so the page cannot show why the autoscaler scaled.
