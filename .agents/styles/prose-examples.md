# Prose rewrite examples

Read these twelve before/after/why examples when rewriting PR prose. They show
what information to keep, remove, or explain. The subjects identify the kind of
comment or document being edited. Verify each target’s implementation and
available evidence before applying an example’s wording or factual claims.

The before passages illustrate wording or correctness problems. Some after
passages use additional evidence described under Why. Preserve those distinctions
when editing this guide; the before passages are intentional examples.

### 1. Exact attribute names and operation

Subject: Function comment: data-point attributes.

Before:
A data point's attributes are its series identity, so beside the authored ones only the frame stamps of a frame-hosted run join (a stable hosting identity). The per-record runtime attributes (`noemata.event.id`, `noemata.workflow.run_id`, `noemata.workflow.occurrence`) are logs-only: each would fork the series per point, per run, or per occurrence, and metrics need no dedup id — a replayed batch lands as identical rows the max-then-sum read absorbs. The workflow identity stays on the scope.

After:
Returns the record's attributes, adding or overriding `noemata.frame.id` and `noemata.frame.instance` when the corresponding record fields are non-null.

Why:
Keep semantically clear serialized names and the verified operation. Remove unrelated replay, scope, and downstream consumer explanations.

### 2. Useful domain qualifiers

Subject: Function comment: grouping metric records.

Before:
Points with the same signal, name, description, and unit merge under one metric entry; a differing descriptor is its own entry rather than an error, so one misdescribed child never poisons the batch.

After:
Groups metric records by signal, name, description, and unit.

Why:
The word metric distinguishes related grouping functions for logs. Describe the grouping directly; the narrative about a child adds no useful contract.

### 3. Direct definitions

Subject: Field comment: request-cache outcome.

Before:
`miss` is the outcome for the call that started the query. The call that joined that execution reports `shared`, and the call that replayed its completed result reports `hit`. Both waited on another call's work and cost the database nothing. These outcomes distinguish a new execution, a shared execution and a replayed result.

After:
Reports whether the call started a request (`miss`), reused a running request (`shared`), or reused a cached result (`hit`).

Why:
Use request terminology and define the outcomes directly. Do not repeat the distinction or imply that a cached result waited for an execution.

### 4. Problem, impact, cause, fix

Subject: Release note: workflow telemetry memory leak.

Before:
Workflow telemetry deliveries use deadlines that release their signals when the deliveries settle.

After:
Fixed a memory leak in workflow telemetry delivery that caused a demo runner's memory usage to grow by about 15 MiB per day. Completed deliveries retained abort signals. Deliveries now use deadline signals that are aborted when the work finishes.

Why:
Lead with the problem and impact, then concise cause and fix. The measurement requires investigation evidence; this rewrite uses facts beyond the before sentence. Code alone cannot establish the production measurement. Do not invent such facts or turn one observation into a universal guarantee.

### 5. Field descriptions

Subject: Field comment: trace context.

Before:
The span the records were emitted under, as hex ids — the `workflow.run` span of the producing run, so a record joins the trace of the run that produced it. `null` when no span is active (telemetry off, or a caller outside a run).

After:
Trace and span IDs for the run's active context.

Why:
Identify what the field holds. Remove the consumer narrative. Retain an absent-value constraint when callers need it to use the field correctly.

### 6. Conversion behavior

Subject: Function comment: AnyValue conversion.

Before:
`null` only for a top-level `null`/`undefined` (the attribute is omitted). A number always encodes as a double — one wire type per key, never flipping between int and double by runtime value — and an array element that is NULL stays in place as the empty `AnyValue`.

After:
Converts an unknown value to AnyValue. Numbers become doubles, and null/undefined array elements become `{}` to preserve their positions when exporting to OTLP.

Why:
Start with the function’s purpose and retain useful conversion behavior. Drop the wire-type essay. Document additional return constraints if needed for correct use.

### 7. Product behavior before internal names

Subject: User documentation: emitting telemetry.

Before:
The workflow submits an `EmitBatch` with a projected table, serializable child instructions, and pinned occurrence defaults. The telemetry task validates rows, builds records, groups them by resource and scope, and encodes OTLP/HTTP JSON. It reports invalid projections separately and delivers successful sibling records. Online validation materializes locally and reports failures without sending data.

After:
Workflows emit detector-specific telemetry, such as alerts, changes, and recommendations, alongside framework telemetry. An EmitBatch carries a batch of emitted records.

Why:
This is a preferred opening, not a complete replacement for the paragraph. Introduce the user’s operation before an internal type; explain necessary terms. Keep subsequent verified behavior and limitations relevant to that reader.

### 8. Direct lifecycle behavior

Subject: Inline comment: image reads during panel teardown.

Before:
Reading has no abort signal: the attachments outlive the panel, so an image the user pasted is attached when the panel has closed meanwhile.

After:
Unmounting the panel does not abort image reads.

Why:
Describe what happens on unmount. Avoid abstract lifetime wording such as “the store outlives the panel.” Keep the relevant cancellation behavior without implying the store itself performs the reads.

### 9. Preserve restrictions

Subject: Function comment: cell-value formatting.

Before:
Converts a value to cell text, applying its formatter when present.

After:
Converts a cell value to text. Applies the formatter only to numbers and bigints, converting bigints to numbers first. Null, undefined, and nested tables produce an empty string.

Why:
Simplification must not broaden behavior. The numeric-only condition and bigint conversion are relevant constraints, not filler.

### 10. Keep independent conditions separate

Subject: Change summary: empty descriptions and row-link labels.

Before:
Empty descriptions and row-link labels are omitted when no anchor is rendered.

After:
Empty descriptions are omitted. Row-link labels are hidden when no anchor is rendered.

Why:
The before sentence incorrectly applies the no-anchor condition to both behaviors. Preserve which condition governs which action when combining clauses.

### 11. Distinguish calculation from effect

Subject: User documentation: text-column sizing.

Before:
Text columns have a minimum width of 6 characters and a maximum of 48.

After:
Text columns share the available width according to their content. Long values stay on one line and end in an ellipsis.

Why:
For user docs, explain observed behavior. A bound on the calculated sizing input is not a bound on rendered geometry. A field description could instead say “Content-length estimate used to divide available width between text columns.” Verify implementation and consumer before making a geometry claim.

### 12. Avoid vague conditions

Subject: Function comment: paragraph overflow.

Before:
When a cell has a width, its text stays on one line and ends in an ellipsis.

After:
Keeps paragraph text on one line and truncates overflow with an ellipsis.

Why:
“Has a width” explains little. Describe the behavior directly unless the reader needs the precise condition.
