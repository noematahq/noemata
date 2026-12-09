# Service — data reference

`k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/services/{K8sServiceName}` shows one Kubernetes Service's endpoints. A Kubernetes Service is not an OTel service: `K8sServiceName` is the object's `k8s.service.name`, and `ServiceName` (`service.name`) is `''` on every row of this stream.

## Identity

- `K8sServiceName` with the namespace and cluster is the route; `K8sServiceUid` (`k8s.service.uid`) is on every row (verified: 5,841 of 5,841 rows in 30 minutes).
- `K8sServiceType` is `k8s.service.type` (ClusterIP, NodePort, LoadBalancer, ExternalName). The demo also enables `k8s.service.publish_not_ready_addresses` and `k8s.service.traffic_distribution` on the receiver; the views expose no scalar for them.

## Sources

`k8s_service_endpoints` (cluster receiver): `k8s.service.endpoint.count`, one series per `k8s.service.endpoint.condition` (`ready`, `serving`, `terminating`), `k8s.service.endpoint.address_type` and `k8s.service.endpoint.zone` datapoint attribute set. The stream's identity includes `Attributes`, so the three conditions stay separate series. `ServiceEndpoints` is a `level` with `reduce` and `combine` `max`.

The frame’s `k8s_object_events` table filters `k8s_events` to this object. It disables automatic route scoping because event rows identify objects through event columns. The rail’s Events row and the Events table read this view.

## Page

The detections rail, an Endpoints table grouped by `K8sServiceType` and `K8sServiceEndpointCondition` with the endpoint count and the Service UID, and the Events table. The Events table (`k8s/events.templates.json#/block/object_events`) lists the object's Kubernetes events latest first: type (Warning or Normal), reason, kind, the object as a link to its page when it has one, recurrence count and message.

## Detections

`service_endpoints_gone` groups by `K8sClusterName`, `K8sNamespaceName` and `K8sServiceName` and observes this page. It reads the `ready` condition only, because a terminating endpoint must not mask an empty ready set. Its guide uses the `service_endpoints` cell of `k8s/guides.templates.json`.

## Limits

- The receiver emits no selector, so the page cannot list the pods behind a Service, and a Service cannot be linked to its workload or to the OTel service its pods run. The namespace page's Services running here table has the same limit.
