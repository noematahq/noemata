# Workflow telemetry delivery

Workflows produce telemetry for detections and runtime operations. Detection records describe findings such as alerts, changes, and recommendations. Detection rules can also emit metric points for their measurements. Workflow steps use `@expr/emit` to create custom log records and metric points. The `@expr/log` step writes to server logs. Runtime instrumentation records each workflow run and tracks scheduler activity through OpenTelemetry.

Detection records and custom `@expr/emit` records enter the emitter in an `EmitBatch`, its unit of delivery. A batch contains either ready-made records or an input table with instructions for making records from its rows. It also includes workflow, run, and step identity plus default timestamps for records without an authored time. Each instruction names a log or metric and describes how to fill its fields from a row.

Detector-owned emits compose source decoration and the emission projection into one cached statement. Each emit keeps its own failure boundary. Authored `@expr/emit` still returns its input table.

The telemetry task is the queued handler that processes each batch. For table-based batches, it applies the instructions to table rows to create records. It groups records by resource and workflow scope, encodes OTLP/HTTP JSON, and sends logs to `/v1/logs` and metrics to `/v1/metrics`. A failed instruction does not prevent other instructions in the batch from delivering. Online validation builds records locally and reports failures without sending data.

## Admission

`createWorkflowEventEmitter` queues batches without waiting for space. `workflows.delivery` sets limits for active and queued batches and their bytes. It also selects `drop_newest` or `drop_oldest` for overflow. The queue processes one batch at a time. Log and metric requests for that batch run concurrently.

Drop counts include candidate rows before each instruction's filters are applied. Table-batch byte accounting sums retained Arrow buffer bytes, encoded instruction bytes, and V8-serialized occurrence identity, timestamp defaults, and column codecs. Shared allocations count once per batch, including cached instructions; slices count their entire backing allocation. Inline tables with retained IPC use its byte length. Accounting excludes reader objects, encoded output, and temporary allocations. Ready-made records use V8-serialized snapshot bytes to preserve bigint attributes without JSON conversion.

Delivery snapshots occurrence values and column codecs. Top-level table annotations and column presentation metadata stay with the producer's table and are excluded from delivery. Nested-table codec sidecars remain complete because they participate in decoded values. Other consumers retain the original metadata. Mutable instruction submissions receive a new snapshot each time; planner-owned instruction trees are immutable.

## Encoding and workers

The emitter publishes immutable Arrow buffers when a table enters the threaded queue. Received buffer descriptors are forwarded without constructing column readers. Shared buffers remain shared; ordinary buffers are cloned when posted. Other tables publish packed shared copies of the used spans of their backing buffers. Source tables remain usable by other consumers and caches. Delivery uses the main-thread queue. The server does not install a worker-to-worker port.

Planner-owned emission instructions are encoded once per owner in a SharedArrayBuffer. Their structural ID hashes the versioned encoding with the same MurmurHash3 algorithm as executable plans. Each submission carries the handle; worker eviction and replacement require no registration handshake. Each isolate's structural cache holds at most 256 instruction trees and 8 MiB of encoded bytes; decoded heap is additional. Weak owner entries retain published handles while their immutable planner owners remain alive. The worker reuses decoded instructions across batches. Occurrence defaults and table data remain per submission.

When a collector is configured, the server registers one persistent worker for telemetry delivery. `telemetry_worker.ts` calls `serveNativeWorker` to serve the delivery handler. Disabling workers globally or for telemetry runs the handler on the main thread. Inline delivery uses the original immutable Arrow table and extraction options. Admission counts backing bytes without encoding IPC or constructing received column readers. Threaded delivery uses the standard extraction described in the SQL worker README. The worker entry imports record construction and OTLP encoding without importing the planner, authored schema graph, application bootstrap, or telemetry SDK initialization.

## Context and failures

Each queued batch retains the async context of its submitter. The trace and span IDs pass to the delivery handler and appear in OTLP logs. Failures while creating records from table rows include workflow, run, and step identity. Failures in ready-made record batches include run IDs. `noemata.workflow.delivery.failures` counts record creation failures, collector request failures, and delivery task failures by `noemata.delivery.failure.kind`. Shutdown cancellations use the drop counters.

## Shutdown

Workflow steps do not wait for queue space or delivery. The server owns accepted batches. During shutdown it stops the workflow scheduler, drains delivery, and terminates the pools. A main-thread deadline can terminate a worker while it creates records from table rows. Closing the emitter stops admission and sets a deadline for draining queued batches. If shutdown times out, it cancels active work and drops waiting batches. Delivery does not retry or buffer durably. Inline synchronous work cannot be interrupted until it yields.

`await_delivery`, compression, and alternative wire formats are not implemented.
