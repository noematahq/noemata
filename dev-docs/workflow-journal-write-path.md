# Workflow execution and storage

## Responsibilities

- FrameStore resolves the current definitions and borrowed views through the scheduler's shared definitions working directory (`openDefinitions` in `packages/noemata-scheduler/src/create_workflow_scheduler.ts`), which caches file contents in a `MemoryFileContentCache`.
- WorkflowStore batches current-record reads, occurrence admission, state reads, and state publication.
- WorkflowScheduler spreads overdue starts over 30 seconds by workflow reference and paces backfills across polls before offering them. Recovery delays are in memory; durable admission still owns cursor advancement.
- WorkflowRunDispatcher limits active runs, leases stateful workflows, and retries candidates after failed admission.
- The executor evaluates in memory and exports only successful state or deliberately yielded initialization progress.
- Run history is best-effort OpenTelemetry. No execution waits for history export.

## Request dependencies

```text
tick: refresh definitions + read current records
                         |
                  acquire run/workflow leases
                         |
          +--------------+--------------+
          |                             |
     admit occurrences            load state payloads
          +--------------+--------------+
                         |
                 evaluate in memory
                         |
           write successful state payloads
                         |
             CAS current state pointers
                         |
                  release leases

run history --> telemetry queue (no awaited export)
```

Admission and state reads run concurrently. Execution starts only after both settle.
A failed preparation may consume an occurrence; it must not execute later.
Stateless runs have no payload read or publication. Successful publications and
lease releases batch at the end of an event-loop turn. Intermediate step and
progress callbacks perform no storage operations.

## Storage and failure contract

`schedule.json` is a file of the atomic area `workflow_schedule_state`, held as a
coordinator value keyed by its path. KeeperMap deployments store it under
`r:<path>`. `local` deployments store it as a SQLite value under
`coordination.local.path`. Scheduler processes on one machine share that database
and the state payload directory. Each scheduler uses a distinct lease holder.
A process crash retains its claims and leases until expiry; subsequent admission
and current-record publication remain conditional across processes.

Current records contain the last attempted occurrence, update time, state version,
and committed payload reference. State payloads are immutable
`state-<timestamp>-<hash>.bin` files beside `schedule.json`. They use compact JSON
with the existing encoded detector state; Arrow values retain their types.

- Admission consumes an occurrence before queries or effects begin.
- Payload creation precedes pointer publication. Failed pointer publication leaves an orphan that expires by TTL.
- CAS compares the content hash of the previous current record. A superseded writer cannot publish state.
- Failure leaves the last committed state unchanged. Process restart never resumes the failed occurrence.
- An initialization yield saves its horizon, completed step outputs, and unfinished-step progress. The current record marks the occurrence as continuing. The next scheduler poll offers that occurrence, and admission clears the mark. A failed or killed slice leaves the saved batch for the next scheduled occurrence, which starts under a new run ID. Completed steps are not repeated; outputs from failed attempts are discarded.
- Completing initialization retains its endpoint as a catch-up bound for the next regular occurrence.
- State publication and external emission are not atomic. Effects remain best-effort, with stable event identities for downstream deduplication.

## Retention and rollout

State payloads use the existing `workflow_state` area, pattern
`**/.shared/workflows/*/*/state*`, and `schedule_state_retention_days`.
This TTL applies to blob bytes as well as version rows. Logical deletion alone
does not reclaim immutable ClickHouse blobs. Local deployments use the area
sweeper. Expired state resets to empty; expired idle cursors discard catch-up debt.

Stop all old schedulers before rollout. Old coordination cleanup does not
preserve `r:` records, and mixed execution contracts cannot deduplicate each
other's admissions. Update both file tables' materialized area expressions out of
band before writing the new payload paths; retain the same area IDs and sorting
keys. No production DDL is applied by this change.

The runtime accepts only the current state format. Preserve the GCP deployment's
detector state through a one-off migration while its schedulers are stopped:
back up its files and coordination records, convert each state into a timestamped
payload, then publish its current record with the saved occurrence and version.
Verify payload hashes and state contents before restarting. State payloads must
exist before their current records are published. Convert file-backed current
records too if that backend is in use. Do not import unfinished runs.
Alternatively, explicitly reset workflow state and allow fresh initialization.
Rollback requires restoring the pre-upgrade deployment state.

SQLite and Keeper current rows expire logically on read but remain physically present,
one per workflow reference. Deleted-workflow record cleanup and inferred crash
telemetry are follow-up work. Neither blocks later occurrences.

See [Workflow testing](workflow-testing.md) for verification commands.
