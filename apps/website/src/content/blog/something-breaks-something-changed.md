---
title: 'If something breaks, something has changed'
description: 'Notifications are the least interesting part of an alerting system. Noemata focuses on recording changes instead.'
date: 2026-12-15
thumbnail: ../../assets/blog/something-breaks-something-changed/thumbnail.png
hero: ../../assets/blog/something-breaks-something-changed/alerts-and-changes-overview.png
---

I am assuming you, the reader, are familiar with the software development lifecycle. You probably shipped something, and the thing you shipped broke, and it broke without you being aware of it. This experience helped you graduate from a software engineer to a Software Engineer. As a Software Engineer, you've now configured alerts that ping you (on Slack, via email, on your phone, preferably all three at the same time) when that thing breaks. You, the Software Engineer, are now looking at dozens and dozens of notifications, all bright red, all in capital letters, all equally important, and all equally ignored. As a Software Engineer, you now hate alerts, with a passion.

In incidents, noisy alerts distract you more than they help. They can help you figure out what is wrong, but they cannot tell you why. To figure that out, the next question to ask is: what changed? Changes can come in many shapes and sizes:

- A new version of the app was rolled out, changing a response payload that breaks existing clients;
- The available memory of a container was decreased, increasing garbage collection pressure and increasing latency;
- You've switched to a cheaper instance type in AWS, with slower CPUs.

But it's not always configuration or code:

- There's an increase in concurrent users;
- An error occurred that never happened before;
- Latency is unexpectedly high for a given endpoint.

None of these warrant being paged, and most of them do not deserve a Slack notification either. But if your app breaks for users, and you do get paged, these data points will be extremely helpful to get to the bottom of the issue.

## Change detection in Noemata

Noemata allows you to schedule workflows: a pipeline of queries and operations that gets executed at a set interval. In many cases, this workflow will use a built-in detector type:

- `threshold`: a given value exceeds or drops below a given threshold;
- `burn_rate`: an SLO's error budget is being consumed faster than expected;
- `appears`: an identity or value shows up for the first time;
- `disappears`: a previously seen entity stops reporting;
- `value_change`: a tracked attribute of an entity changes;
- `changes`: a change point is detected in a time series, such as a sustained step, a spike, or a trend change;
- `extract`: specified important events are copied from raw telemetry and annotated with change and severity markers.

Additionally, Noemata separates alerts from notifications: alerts are stateful (i.e., it is a state that is ongoing) and can recover, and changes are events that happen once. Notifications happen through connectors - these are side-effects that call out to an external system, such as Slack or webhooks.

These events are emitted by Noemata via OTLP - they end up in the same bucket as your Observability data, and you can visualize them like any other telemetry. They're usually visualized with the Timeline component:

![Alerts and changes timeline showing stateful alerts above point-in-time change events](../../assets/blog/something-breaks-something-changed/alerts-and-changes-rail.png)

Modeling alert and change events as if they were logs and metrics enables users and agents to more effectively understand what is happening in your system:

- **OpenTelemetry/Semantic Conventions compatibility**: Every detection inherits the resource attributes from the entity it evaluated (`service.name`, `host.name`, `k8s.pod.name`, `k8s.namespace.name`), making it easy to integrate with tools that understand OpenTelemetry. You can also manually ingest change events without Noemata. It's just data.
- **Entity correlation**: Because a Kubernetes pod scale, a host reboot, and a service SLO burn all share the same resource attributes as the evaluated entity, they land on the same entity timeline. You can see what changed in your infrastructure right next to the service alert it triggered.
- **Joining alerts and changes into existing views**: Detections are effectively logs (change events and transitions) and metrics (alert state summaries). Since these end up in the same tables as your other telemetry, you can analyze and visualize them with a single SQL query. An inventory table of services or hosts can show active alert counts and recent changes alongside latency and error rates, and a service map can highlight which nodes are currently firing or recently deployed.
- **Meta alerts**: Techniques like alert grouping or correlation are enabled by virtue of alerts and changes being queryable. Noemata ships rules that group simultaneous fires into a single `alert_storm` or `correlated_alerts` event, and an `alert_flapping` rule that flags noisy detectors firing and recovering repeatedly over 24 hours.
- **Long-term analytics and agent investigations**: Alert transitions and readings remain queryable over time for reporting (MTTR, noisiest rules, daily change digests), and agents investigating an incident can pull both what broke and what changed across the stack in a single SQL query.

![Active alerts waffle map alongside the OpenTelemetry service map with alert states joined onto services](../../assets/blog/something-breaks-something-changed/active-alerts-and-service-map.png)

## The data is already there

Change tracking is not new. Many platforms have an API where you can submit changes like deployment annotations. But separate API calls require discipline and are hard to scale, and these annotations often end up in entirely different systems or databases, disjoint from the rest of your Observability data.

Noemata's detectors leverage Semantic Conventions and its understanding of the semantic layer to provide you with out-of-the-box change detectors:

- **Hosts**: `host_rebooted` tells you when a host restarted, by looking at `system.uptime` with an `appears` detector. `host_resized` uses a `value_change` detector to record when CPU or memory changes;
- **Services**: `new_service_version` detects service version rollouts, `new_error_signature` detects a never-seen-before error, and `db_latency_change` monitors change points in the latency of database requests;
- **Kubernetes**: By tracking replica counts per Deployment and StatefulSet with the `value_change` detector, `workload_scaled` keeps track of scale-ups and scale-downs as they happen;
- **ClickHouse**: `schema_changed` and `settings_changed` monitor changes in ClickHouse settings and table schemas.

## Less noise, better answers

Change detection helps you reduce alert fatigue by separating recording of important events from being notified of each one. It also helps correlate these events to entities and impact and can dramatically speed up incident investigation. No system is perfect, and you'll still get paged, but at least you will know where to look.

Noemata ships with hundreds of these detectors built in for OpenTelemetry, ClickHouse, Claude Code, and other integrations. Try it out now:

`$ npx noemata demo`

Or initialize a project against your own ClickHouse instance with `$ npx noemata init`.
