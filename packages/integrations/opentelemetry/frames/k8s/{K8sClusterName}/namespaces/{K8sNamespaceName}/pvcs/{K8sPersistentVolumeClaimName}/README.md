# PersistentVolumeClaim — data reference

`k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/pvcs/{K8sPersistentVolumeClaimName}` shows one claim's phase, capacity and the pods that mount it.

## Identity

- `K8sPersistentVolumeClaimName` with the namespace and cluster is the route; `K8sPersistentVolumeClaimUid` (`k8s.persistentvolumeclaim.uid`) is on every row (verified: 295 of 295 rows in 30 minutes). `K8sStorageClassName` is `k8s.storageclass.name`.
- A kubeletstats volume of type `persistentVolumeClaim` carries `k8s.persistentvolumeclaim.name` (verified: all 60 such `k8s.volume.capacity` series), which is how the claim's route scopes the `k8s_volumes` table.

## Sources

| Table               | Receiver         | Reads                                                                                                                                                                                                                                                |
| ------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k8s_pvc_status`    | cluster receiver | `k8s.persistentvolumeclaim.status.phase` (one series per `K8sPersistentVolumeClaimPhase`, value 1 for the active phase) as `PvcPhaseActive`; `storage.capacity` and `storage.request` as `PvcCapacity` and `PvcRequest`, whose series carry no phase |
| `k8s_volumes`       | kubeletstats     | `VolumeAvailable` and `VolumeCapacity` per pod and `K8sVolumeName`, for volumes that name this claim                                                                                                                                                 |
| `k8s_object_events` | events receiver  | `k8s_events` narrowed to this object's events on the frame with `disable_auto_scope`, read by the rail's Events row and the Events table                                                                                                             |

## Page

The rail with a Claim facts panel beside it (requested and provisioned capacity, storage class, claim UID, each read with `anyIf` over `k8s_pvc_status`), a Phase table with one row per phase and `PvcPhaseActive`, Mounted by: one row per pod and volume name with available and capacity bytes (a row opens the pod), and the Events table. The Events table (`k8s/events.templates.json#/block/object_events`) lists the object's Kubernetes events latest first: type (Warning or Normal), reason, kind, the object as a link to its page when it has one, recurrence count and message. A claim's events are the provisioner's `Provisioning`, `ProvisioningSucceeded` and `ProvisioningFailed` reasons.

## Detections

`pvc_not_bound` groups by `K8sClusterName`, `K8sNamespaceName` and `K8sPersistentVolumeClaimName` and observes this page; it reads the `Pending` and `Lost` phase series from `metrics_sum` (warning on Pending, critical on Lost). The volume rules `pvc_low_space`, `pvc_forecast`, `pvc_oversized` and `volume_inodes_low` read `k8s_volumes` by pod and observe the pod page; their guides use the `pod_volume` cell of `k8s/guides.templates.json`.

## Limits

- Claim rows carry no volume name and PersistentVolume rows carry no claim reference, so a claim cannot be linked to the PersistentVolume that backs it.
- `PvcCapacity` and `PvcRequest` read separate series from the phase series, so a Pending claim shows a request and no capacity.
- Mounted by lists only pods a node agent has reported; a claim with no running pod has an empty table.
