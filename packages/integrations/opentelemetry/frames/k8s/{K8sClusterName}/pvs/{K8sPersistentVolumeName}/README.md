# PersistentVolume — data reference

`k8s/{K8sClusterName}/pvs/{K8sPersistentVolumeName}` shows one cluster-scoped volume's phase, capacity, class and reclaim policy. PersistentVolumes have no namespace, so the route sits beside `nodes` under the cluster.

## Identity

- `K8sPersistentVolumeName` with the cluster is the route; `K8sPersistentVolumeUid` (`k8s.persistentvolume.uid`) is on every row (verified: 354 of 354 rows in 30 minutes).
- `K8sPersistentVolumeReclaimPolicy` is `k8s.persistentvolume.reclaim_policy`, which must be enabled under the cluster receiver's `resource_attributes`; `K8sStorageClassName` is `k8s.storageclass.name`.

## Sources

`k8s_persistent_volumes` (cluster receiver, `metrics_sum`): `k8s.persistentvolume.status.phase`, one series per `K8sPersistentVolumePhase` with value 1 for the active phase, as `PvPhaseActive`; `k8s.persistentvolume.storage.capacity` as `PvCapacity`, whose series carries no phase.

The frame’s `k8s_object_events` table filters `k8s_events` to this object. It disables automatic route scoping because event rows identify objects through event columns. The rail’s Events row and the Events table read this view.

## Page

The rail with a Volume facts panel beside it (capacity, storage class, reclaim policy, volume UID, each read with `anyIf`), a Phase table with one row per phase and `PvPhaseActive`, and the Events table. The Events table (`k8s/events.templates.json#/block/object_events`) lists the object's Kubernetes events latest first: type (Warning or Normal), reason, kind, the object as a link to its page when it has one, recurrence count and message.

## Detections

No shipped rule groups by `K8sPersistentVolumeName`, so the rail shows nothing until a rule observes this route. `pvc_not_bound` covers the claim side.

## Limits

- Volume rows carry no claim reference, so the page cannot link to the claim that binds the volume, and a Released volume cannot name the claim it held.
- The receiver reports no usage for a PersistentVolume; usage is on the claim's page through the pods that mount it.
