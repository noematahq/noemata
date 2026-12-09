---
title: 'Alerts & workflows'
description: 'Workflows run detections, SLO burn-rate evaluations, and step pipelines on a schedule, emitting alerts, change events, recommendations, and reports.'
---

A **workflow** is a named configuration of executable work over your data. It has a short `title`, optional `description` and `guide`, a required `enabled` boolean, a schedule, and either inline `execute` logic or a `use` reference to a parameterized **workflow template**. The scheduler runs a workflow only when `enabled` is `true`. Each workflow has its own execution history and carried state. A **run** is one execution. A template has no schedule or enabled state and cannot run by itself.

A workflow executes a declarative **detection** or a checkpointed step pipeline. Detections evaluate thresholds, appearances, disappearances, series changes, error-budget burn rates, or extraction queries; see [Detections](../reference/frame-schema.md#detections). A detection is defined, scheduled, and run as a workflow.

Workflows live in the [file store](../workspace/index.md) beside your frames, as named entries in a `*.workflows.json` file:

```json
{
  "workflows": {
    "service_error_rate": {
      "title": "Service errors",
      "description": "The share of failed requests per service, over 5% for a minute.",
      "enabled": true,
      "schedule": { "every": "1m", "delay": "30s" },
      "execute": {
        "steps": [
          {
            "@expr/query": {
              "from": "services",
              "select": { "as": { "ServiceName": "ServiceName", "value": "ErrorRate" } }
            }
          },
          { "@expr/filter": { "where": "value > 0.05" } },
          { "@expr/emit": { "log": { "event_name": "acme.error_rate.breach" } } }
        ]
      }
    }
  }
}
```

Four facts hold throughout this section:

- **A workflow uses the view of the frame of its file.** `foo.workflows.json` uses a frame at `foo`, then the frame of its folder. A file such as `foo/index.workflows.json` uses a frame at `foo`, then the matching `{Param}` frame, then the frame of its parent. A workflow in `services/redis/` uses `services/{ServiceName}` with `ServiceName = "redis"` when the folder has no frame of its own. The view's timestamp scopes queries to each run's evaluation window. Workflows use the same vocabulary as pages.
- **The runtime carries state between runs.** `@expr/workflow_state` reads values published by the previous occurrence; `@expr/set_workflow_state` stages values for the next one. The runtime records state in run checkpoints.
- **Workflow steps read workspace files.** `@expr/from_arrow`, `@expr/from_csv`, and `@expr/from_json` can read files from the workspace running the workflow. For example, a step can join a pricing table to query results. See [table factories](../pages/expressions/transforms.md#table-factories).
- **Workflows produce telemetry.** `@expr/emit` creates custom OpenTelemetry log records and metric points. Detections emit records for findings such as alerts, changes, recommendations, and extractions. Runtime telemetry describes workflow runs and scheduler activity. See [record conventions](../reference/record-conventions.md) for field details.

## What runs by default

Deployment scheduling requires `workflows.enabled: true` in `noemata.json` (default `false`). Setup offers to enable scheduling, and `noemata compose up --edit` turns scheduling off for that run. Enabling the deployment switch runs the installed packs' enabled rules. `workflows.selection` decides whether the published workflows, your local ones, or both run; see [What the scheduler reads](operations.md#what-the-scheduler-reads).

Integration packs configure enabled workflows and disabled opt-ins, including faults, changes, recommendations, reports, and on-demand rules. These per-rule defaults apply only when deployment scheduling is enabled. Existing explicit user overrides are preserved. Each pack README lists each rule's default, record kind, and source requirements.

Customize individual rules in `detectors.workflows.overrides.json`. Rules marked `off · site` also require a deployment-specific SLO, budget, or latency target:

```json
{
  "workflows": {
    "entry_latency": { "enabled": true },
    "client_ip_concentration": { "enabled": false }
  }
}
```

`noemata workflow enable <path>#<name>` and `noemata workflow disable` write this entry for you ([CLI reference](../reference/cli-commands.md#workflow)). Keep your configuration in `.overrides.json` files; the integration install rewrites pack files and preserves these overlays.

## Briefs and reports

Pack `reports.workflows.json` files configure alert briefs, daily change and open-alert digests, and weekly recommendation, rightsizing, storage, and coding-agent usage reports. Reports run when deployment scheduling is enabled, except the explicitly disabled escalation reminder. Customize them through `reports.workflows.overrides.json`. Enabling an on-demand workflow does not add a schedule; configure a schedule separately to run it periodically.

Reports emit `noemata.report` and briefs emit `noemata.brief`, both available in `@opentelemetry/views/extractions`. `ReportKind` identifies the report; `BriefFor` links a brief to its alert event ID. These workflows record message bodies but do not deliver notifications. Open-state reports use the latest transitions retained within 30 days; they cannot reconstruct instances with no retained transition. Each pack README documents source and coverage limits.

## In this section

- **[Authoring workflows](authoring.md)** — workflow templates, connectors, managed and environment secrets, follow-up `then` branches, effect previews, and HTTP / SQL assertion shapes.
- **[Set up and test connectors](test-connectors.md)** — configuring Slack and GitHub connectors and testing them with `noemata connector test`.
- **[Manage credentials](manage-credentials.md)** — importing, rotating, inspecting, and deleting credentials with `noemata secret`.
- **[Schedules & windows](schedules-and-windows.md)** — cadences, evaluation windows, `delay`, the per-workflow phase, time zones, and catch-up after downtime.
- **[Operating workflows](operations.md)** — what the scheduler reads, run history, versioning state, failure semantics, and schema upgrades.

For the step pipeline, workflow state, and detection schemas, see the [frame schema reference](../reference/frame-schema.md#workflow-state).
