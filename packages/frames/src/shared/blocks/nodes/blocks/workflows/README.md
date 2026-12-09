# `@block/workflows`

Lists workflows as a table with one row per workflow and its run history from
`@core/views/workflows`.

`scope` limits the list to workflows hosted by the current route (`frame`, the
default), by it and the routes below it (`subtree`), or to the whole workspace
(`all`). On an inherited `+/` route, the current route is the host route. The
rows are the `@expr/from_workflows` rows for the matching `filter.owner`, and
the list updates when a workflow file changes.

The workflow columns are `Ref`, `Name`, `Path`, `FrameId`, `FrameRoute`, `Local`, `Enabled`,
`Title`, `Description`, `Kind`, `Detection`, `Stateful`, `Scheduled`,
`Schedule`, `IntervalMs`, and `Definition`.

Run-history columns include `RunCount`, `FailureCount`, `LastRunAt`,
`LastOutcome`, `LastError`, `LastRunDurationMs`, `LastPhaseMs` (the schedule
phase of the last run), and `RunDurationP95`. They are empty
while loading and null when no run occurred in the window.

The block uses the host frame's time range. It does not inherit the host frame's
filters.
