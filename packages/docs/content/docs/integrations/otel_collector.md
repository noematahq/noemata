---
title: 'OTel Collector'
description: 'A health dashboard and detections for OpenTelemetry collectors that send their own metrics and logs to Noemata — throughput, refused and failed items, queue saturation, restarts, and versions.'
---

An OpenTelemetry collector reports its health through internal metrics and logs. The managed collector routes this data through its OTLP receiver into ClickHouse every 30 seconds; see [Monitoring the collector](../connect-data/send-telemetry.md#monitoring-the-collector). The `otel_collector` integration builds a dashboard and detections from the managed collector's data and from other collectors that send their own data to Noemata. The integration doesn't collect data itself.

## What it installs

The dashboard shows receiver and exporter throughput, refused and failed items, sending-queue saturation, process health, and collector logs. A rising queue or burst of exporter errors can help locate a pipeline problem.

When workflows are enabled, detections report dropped data, queue pressure, throughput changes, memory-limiter activity, restarts, new and disappeared collectors, version changes, and outdated versions. Detections appear on the `@otel_collector` overview and on the collector's service page under `@opentelemetry/services/`.

## Prerequisites

The managed collector (`collect.collector.binary`, the default) needs no setup.

A collector that Noemata doesn't manage, such as a Kubernetes DaemonSet or a gateway deployment, needs the following:

- **Self-telemetry over OTLP.** Configure `service::telemetry` to export the collector's metrics and logs over OTLP to a receiver whose pipelines write to Noemata's ClickHouse tables. Scraping the collector's Prometheus endpoint doesn't work, because the Prometheus exporter adds `_total` and unit suffixes to the metric names.
- **The default service name.** The integration reads self-telemetry whose `service.name` is `otelcol-contrib`, `otelcol` or `otelcol-k8s`. Don't override `service.name` in `service::telemetry::resource`.
- **A host attribute.** Detections skip a collector that reports neither `k8s.node.name` nor `host.name`. The `resourcedetection` processor's `system` detector adds `host.name` when it runs on the pipeline that receives the self-telemetry. On Kubernetes, `host.name` is the pod name, which changes whenever the pod is replaced, so also set `k8s.node.name`.

This configuration exports self-telemetry to an OTLP receiver on the same host, names the collector, and sets its node:

```yaml
service:
  telemetry:
    resource:
      attributes:
        - name: noemata.collector.instance
          value: edge-gateway
        - name: k8s.node.name
          value: ${env:K8S_NODE_NAME}
    metrics:
      readers:
        - periodic:
            interval: 30000
            exporter:
              otlp:
                protocol: http/protobuf
                endpoint: http://127.0.0.1:4318
    logs:
      processors:
        - batch:
            exporter:
              otlp:
                protocol: http/protobuf
                endpoint: http://127.0.0.1:4318
```

Set `K8S_NODE_NAME` on the collector container from the Downward API field `spec.nodeName`.

## Collector identity

Detections identify a collector by its host and its collector name. The host is `k8s.node.name`, or `host.name` when `k8s.node.name` is absent. The collector name is the first of these that is present:

1. `noemata.collector.instance`. The managed collector sets it to `main`. When the project is in a linked Git worktree, the managed collector sets it to `noemata_wt_<worktree name>`. The `NOEMATA_COLLECTOR_INSTANCE` environment variable overrides both values.
2. `<namespace>/<kind>/<name>` for a collector in a Kubernetes Deployment, StatefulSet or DaemonSet, such as `monitoring/DaemonSet/otel-agent`. The name requires `k8s.namespace.name` and one of `k8s.deployment.name`, `k8s.statefulset.name` or `k8s.daemonset.name`. The `k8sattributes` processor adds these attributes; list `k8s.statefulset.name` and `k8s.daemonset.name` under its `extract.metadata`, because it doesn't extract them by default.
3. The service name, such as `otelcol-contrib`.

A Kubernetes collector keeps its identity when its pod is replaced on the same node. Replicas of one Deployment on the same node share an identity. Restart detection compares each process only with processes that stopped before it started, so overlapping replicas don't count as restarts.

## Settings

None beyond enabling.
