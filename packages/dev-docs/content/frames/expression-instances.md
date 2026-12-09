# Expression instances

Every `@expr/*` type is a class that extends `ExpressionInstance`. The
expression registry holds `ExpressionInstanceClass` entries, and the default
export of each type's module is its class. The runtime is in
`packages/frames/src/shared/blocks/runtime/expressions/`.

## Writing an expression type

- Extend `ExpressionInstance<TInput, TOutput>`, pass the
  `ExpressionEnvironment` to `super(env)`, and default-export the class.
  Register it in `registry/expression_compilers.ts` and list the type in
  `registry/create_expression_registry.ts`.
- `next(input)` updates the instance. Return early when `input === previous`.
  For a changed input, compare each part with the previous one and reuse the
  child slots whose part is unchanged. The slot that calls `next` delivers at
  most one value for the change (see "Slots").
- If `next` can throw, store the input only after the throwing work succeeds.
  This lets a caller retry `next` with the same input.
- Create `output$` once, in a field or the constructor. Keep its identity for
  the instance's lifetime. `@expr/raw` exposes its latest input as `output$`,
  so hosts must read `output$` again after each `next`.
- Start work when `output$` gets its first subscriber and stop it when the last
  subscriber leaves. `SwitchedOutput` and `abortableShareReplay()` provide
  this behavior.
- Create every `SwitchedOutput` with `new SwitchedOutput(this.env.owner)`, and
  every child slot, slot list, slot record, `KeyedSlots`, or helper such as
  `QueryPipeline` with `this.env` or an environment derived from it with
  `withContext`. A `SwitchedOutput` created with `null` or with another
  environment's owner does not take part in the updates of the slot that
  holds the instance (see "Streams").
- Declare each computed output once with `Stages` (see "One-shot evaluation").
  Do not write a second implementation for `evaluate()`. Combine child
  outputs or context reads with `stages.map` or `stages.switchMap`, created
  with `new Stages(this.env)`, rather than with `combineLatest`. Only stages
  hold new input values until an update has applied every input (see
  "Update batches").
- `dispose()` disposes every child slot or instance and completes `output$`.
- An rxjs `Subject` used as `output$` is writable. Bridges return the subject
  without wrapping it.
- Read context through `this.env.context`. Do not import from
  `runtime/hooks/`.
- Keep derived values in fields of the instance. Do not add a `WeakMap`,
  `Map`, or module-level cache as a side table.
- Track an execution with `trackExecution(this.env.executions, ...)`
  (`nodes/expressions/query/track_execution.ts`), with the task mode read by
  `executionTracking$(this.env.context, stages)`. Track every asynchronous
  step whose result reaches a block's value, such as a query or a catalog
  listing (`catalogTable$`); see "Loading on block pages".
- State expressions (`@expr/state`, `@expr/url_state`, `@expr/local_state`)
  keep their subject and value when authored `defaults` and `schema` have the
  same JSON (`sameJsonValue`). A changed definition reseeds from the first new
  default; the medium-backed types use the stored value when one exists.
  `AuthoredDefaults` (`runtime/state/authored_defaults.ts`) evaluates defaults
  and detects definition changes.
- Instances do not throw `BlockSuspendSignal`, with one exception: an instance
  that must hand out a `Subject` when `next` returns throws the signal from
  `next` while the value the `Subject` depends on is missing (`@expr/state`,
  `@expr/url_state`, `@expr/local_state`, `@expr/context_state`, `@expr/use`,
  and `@expr/context` for its entries). The slot leaves its value unset after
  a throw, so setting the same value again retries. A retryable signal without
  a promise carries a `retry$` that emits when a retry can progress. For
  `@expr/context_state`, the observable is the context slot it read.
- Test an instance through `createInstanceEnv(types)`
  (`nodes/testing/create_instance_env.ts`), which builds an environment
  without hooks or a zone. `registerProbeExpression` counts creations and
  subscriptions of a child. Tests that use `createCompilerEnv` reach the
  instance through `useCompiler()`.

## Streams

- `SwitchedOutput<T>` replays values from the source set by
  `next(source$)`. Switching sources clears the replayed value. A source that
  completes stays latched and does not complete the output. A source error
  reaches current subscribers; a later subscriber starts the source again.
  `complete()` ends the output.
- `SwitchedOutput.evaluate()` evaluates the current source when it is an
  `ExpressionSource`, and otherwise subscribes the output until its first
  value. That subscription fails with `CompletedWithoutValueError` when the
  current source completes without a value. An evaluation that waits for a
  source evaluates the next source when that source is an `ExpressionSource`.
- `current$` returns the source that `SwitchedOutput` follows. Use it to write
  through an `@expr/state` `Subject`.
- `new SwitchedOutput(owner)` takes the output whose updates it takes part
  in, or `null`. Owners form a tree that follows the slots: an
  `ExpressionSlot`'s output is owned by `env.owner` of the environment the
  slot was created with, and the slot creates its instance in an environment
  whose `owner` is the slot's output.
- `update(change)` runs `change` and emits at most one value for the changes
  made during the call. It keeps the latest source value or error. An output
  in the updating output's tree that switches sources or runs an update
  during `change` becomes a part of the innermost running update among its
  owners. An output outside that tree does not become a part, even when it
  switches during `change`, for example in a subscriber callback or after a
  context write. When `change` returns, the output delivers a kept error, or
  delivers its latest value if no part is pending.
- A part is pending while it is subscribed to a source that has neither
  emitted nor completed since the part switched sources, or while one of its
  own parts is pending. A part without subscribers is not pending. The output
  keeps its latest value while any part is pending, and delivers the first
  value its source emits after all parts stop being pending. When the last
  pending part completes, fails, or loses its last subscriber, the output
  delivers the kept value. Late subscribers receive the last value delivered
  by the output.
- A part that receives a value does not release the kept value by itself,
  because the part's value can reach the output later through asynchronous
  work. If the value never reaches the output's source, for example because a
  `distinctUntilChanged` or `filter` drops it, or because the instance reads
  the part only for side effects, the output keeps the value until its source
  emits again.
- Asynchronous work in an rxjs operator, such as a `switchMap` request, does
  not make a part pending unless the work switches a `SwitchedOutput`.

## Update batches

- `UpdateBatch` (`runtime/expressions/update_batch.ts`) makes every stage of
  one update compute from new inputs only. `env.batch` is shared by every
  environment derived from a root environment. The hooks scopes of every
  block in an engine share the engine's batch (`Hooks.batch`), so an update
  in one block also holds the stages of the blocks it renders.
- `batch.run(change)` runs a change. `ExpressionSlot.set` runs the instance's
  `next` in a run, inside `output$.update(...)`, so the batch flushes before
  the slot delivers its value. A run inside another run or inside the flush
  joins it.
- During a run or the flush, slots, subjects, and context bindings deliver
  their values immediately. A stage that has emitted keeps each new source
  value instead of computing, and registers with the batch. A stage
  subscribed during the run computes its first value at once, from the
  inputs as they are at that time.
- When the outermost run returns, the batch settles each registered stage:
  first the root output of the stage's ownership tree, then the stage itself.
  Settling a node settles its sources first: a stage settles each source, a
  `SwitchedOutput` the source it follows, a context value its current source,
  and `deferSource` the source of its latest subscription. A registered stage
  then computes once from the latest value of each source.
- A switching stage (`stages.switchMap`) settles its sources, selects the new
  source, and then settles the selected source. A branch that the switch
  leaves is unsubscribed before it computes, so `@expr/case` does not run the
  previous branch on the new inputs.
- A batch does not await asynchronous sources. When an update changes both a
  source and the program that consumes it, detach the previous combination
  before changing either input. Reconnect after setting both inputs to wait
  for the replacement source's first value (`@expr/cel`).
- The order covers diamonds whose paths pass through stages, slots, and
  context values: a derived column over the source table it is spliced into,
  two reads of one `@expr/context` entry, and an entry read by its sibling.
- A combination over an rxjs operator chain, such as
  `slot.output$.pipe(map(...))` or a `combineLatest`, has no known sources.
  The chain computes on every source value, and a stage over the chain
  settles only through its own registration, in registration order.
  Instance and block code that combines inputs with rxjs operators is outside
  this guarantee.

## One-shot evaluation

- `ExpressionSource<T>` (`runtime/expressions/expression_source.ts`) has
  `output$` and `evaluate(): T | PromiseLike<T>`. `evaluate()` returns the
  value `output$` would emit first, or throws or rejects with the error
  `output$` would deliver first. It returns synchronously when every input is
  available synchronously. It fails with `CompletedWithoutValueError`
  (`runtime/expressions/expression_source_errors.ts`) when the source of the
  value completes without emitting, even if `output$` remains open.
  Instances, slots, `SwitchedOutput`, stages,
  `constantSource`, `deferSource`, and the streams of `Context.value$`
  implement it.
- `ExpressionInstance.evaluate()` evaluates `output$` when `output$` is an
  `ExpressionSource`. Otherwise it subscribes `output$` once, keeps the first
  value, and holds the subscription until `output$` completes on `dispose()`.
  This read detects an empty completion only when `output$` completes. A
  `SwitchedOutput` inside the stream does not complete, so a type whose
  one-shot form must report an empty completion declares its output with
  `Stages`.
- `new Stages(env)` creates stages; dispose it in `dispose()`.
  `stages.map(sources, project, options)` and
  `stages.switchMap(sources, project, options)` take `ExpressionSource`s or
  plain observables. A switching `project` returns a source, an observable, or
  a promise.
- The stream of a stage combines the sources like `combineLatest` (one
  source emits its values as they are) and holds new values during an update
  (see "Update batches"). It applies `map` or `switchMap` and the share in
  `options.share`:
  `none` (the default), `replay` (`abortableShareReplay()`), or `retain`
  (`shareReplay({ bufferSize: 1, refCount: false })`).
  `options.guard` is a stream operator applied before `project`, such as
  `first()` or `oneEmission(label)`; it must pass the first value through
  unchanged. `options.catchError` gives the stage's value for an error, or
  throws another error. `options.onSubscribe` runs subscription bookkeeping
  for the stream only.
- `evaluate()` of a stage reads each source once, calls `project`, and keeps
  the result while each `ExpressionSource` input evaluates to the same value
  or promise. A pending or settled promise remains the stage evaluation while
  its inputs remain unchanged. A plain observable is read once with its first
  value, and its subscription is held until `stages.dispose()`, which also
  ends query executions in flight.
- A pending stage evaluation counts as a non-blocking execution of
  `env.executions`. `CountedExecutions.idle()` therefore waits for a stage
  that starts an execution in a later microtask. Block pages read `output$`;
  only `evaluateExpression` calls `evaluate()`, so pending stage evaluations
  do not suspend block pages.
- Use `constantSource(value)` instead of `of(value)` for context values,
  overlays, and `@expr/raw` inputs, and `deferSource(factory)` instead of
  `defer` for context reads.
- `pipedExpression({ read, project })` declares a pure transformation as a
  stage. `pipedExpression({ read, operator })` keeps a stream operator and
  falls back to the first value of `output$`.
- Test a converted type with `evaluateBothWays` or `evaluateSlotBothWays`
  (`nodes/testing/evaluate_both_ways.ts`), which assert that `evaluate()`
  equals the first value or error of the stream.

## Slots

- `ExpressionSlot<T>` evaluates one authored value and keeps a stable
  `output$`.
- `set(value)` is a no-op for an identical value. A literal emits that value.
  An authored expression of the current type calls `next(input)` on the owned
  instance. A different type disposes the old instance and calls
  `env.create(type)`. A supplied `ExpressionInstance` is followed and remains
  owned by its caller.
- `replace(value)` creates a fresh instance for every value that differs from
  the previous value. Use it for list positions to keep state with its
  position when another expression shifts into the list.
- For an authored expression, `set` runs the instance's `next` in
  `output$.update(...)` and in a run of `env.batch` (see "Streams" and
  "Update batches"). Stages compute from the new inputs only, and the slot
  delivers at most one value. Tests of emissions across changed inputs should
  set the input through a slot.
- Instance errors reach subscribers as
  `ExpressionError.attribute(expression, error)`, and `evaluate()` throws or
  rejects with the same attributed error. If `set` throws an attributed
  error, the slot remains unset so the caller can retry.
- `ExpressionSlotList<T>` owns one slot per position and uses `replace` for
  each value. `set(values)` returns whether `outputs$` changed; the output
  array changes only when the number of positions changes. Rebuild the stage
  over the outputs only when that array changes.
- `ExpressionSlotRecord<T>` owns one slot per key and uses `replace` for each
  value. `set(values)` returns whether the set of keys changed; `outputs$`
  keeps its identity while the keys stay the same.
- `KeyedSlots` (`util/keyed_slots.ts`) owns one slot per caller-chosen key.
- `mapExpression(project)` creates an instance that evaluates one child value
  and passes each output through a pure function.
- When a list item changes, only its position gets a new instance. The slot
  that set the list keeps its previous value until the new instance emits.

## Environment

- `ExpressionEnvironment` provides `context`, `registry`, `executions`,
  `telemetry`, `owner`, `create(type)`, `withContext(context)`, and
  `withOwner(owner)`.
- `owner` is the output of the slot that holds the instance, or `null` in an
  environment from `createExpressionEnvironment`. A slot creates each instance
  in `withOwner(output$)` of the environment the slot was created with.
- `create(type)` constructs the registered class. If the type's module is
  still loading, it returns a `PendingExpressionInstance`, which keeps the
  latest input and emits nothing until the module loads. A subscribed output
  tracks the load with `trackExecution`; the load blocks the host unless task
  mode is `deferred`.
- `PendingExpressionInstance` passes the kept input to the loaded instance
  outside a render cycle. If `next` throws a `BlockSuspendSignal`, it retries
  the input with `SuspensionRetry` (`runtime/suspension_retry.ts`) when the
  signal's promise settles or its `retry$` emits. The wait is tracked like the
  module load. The output stays pending until the retry delivers the instance
  or a failure. An `evaluate()` in progress waits for that result. A signal
  without a promise or `retry$` fails the output with
  `SuspensionWithoutRetryError`.
- Code that re-subscribes a source after a stream error carrying a
  `BlockSuspendSignal` (`useObservable`, `LatestValue`, form defaults) uses
  `SuspensionRetry`. If the source throws the same signal again, the
  subscription fails with `SuspensionStalledError`. `LatestValue` retains this
  failure while it observes the same source and retries after a different
  source is observed.
- `SuspensionRetry` schedules each retry in a later microtask, including when
  `retry$` already holds a value. This lets the caller retain the subscription
  created by the retry.
- `executions.begin({ blocking })` marks an execution in flight and returns a
  function that ends it. `zoneExecutionTracker(zone)` tracks executions as
  zone tasks; `CountedExecutions` counts them so a host can wait until none is
  in flight; `untrackedExecutions` does not track them.
- `telemetry` is the hosting node's `NodeTelemetryContext`. Executions use
  `activeNodeTelemetryContext() ?? this.env.telemetry`.
- `withContext(context)` returns an environment that reads from another
  context and keeps `owner`. `@expr/context` and workflow step overlays use
  it.

## Block hooks

- `useCompiler()` returns the compile function of the calling hooks scope.
  Each compile key (explicit, or `$auto:<n>` by call order) holds one
  `ExpressionBridge` in that scope (`runtime/hooks/expression_bridge.ts`).
  The bridge evaluates the expression in an `ExpressionSlot` whose
  environment uses the compile context, the scope's registry, a
  `zoneExecutionTracker`, and telemetry derived from the scope's id.
- Calls with the same expression type and compile context reuse the slot.
  Changed inputs reach the existing instance through `next(input)`. The
  returned observable keeps its identity, and nested parts with unchanged
  inputs keep their subscriptions and results. If the output is a `Subject`,
  `compile` returns that subject.
- A changed expression type or compile context under a key creates a new slot.
  Block reducers read its observable as pending. The scope disposes bridges on
  `reset` and `dispose`.
- `useMemoArray` resets the scope of a position whose item changed identity,
  so expressions compiled in that callback get new bridges.
- `compile` throws `BlockSuspendSignal` while the type's module loads, and
  throws errors of `next` as `ExpressionError.attribute(expression, error)`.
  It may be called from stream callbacks outside a cycle; zone notifications
  are paused while it runs.
- A compile context that is a `Map` becomes a `ScopeOverlay` of the scope's
  context. A context that is not recording is wrapped with the node's read
  ledger.
- `useExpressionValue` and `useExpression$` accept an `ExpressionInstance`.

## Loading on block pages

- Before its first render, a block shows a skeleton while a value is pending.
  Pending values come from a new `compile` observable (`useObservable`
  returns `pending`) or a reducer that throws `BlockSuspendSignal`.
- After a block has rendered, a blocking execution keeps its previous render
  with `suspended` set; the app draws `BlockLoadingOverlay` after 200 ms. The
  engine skips the reducer while the block's zone has a blocking task. If a
  reducer starts such a task, the engine discards that cycle's result because
  the reducer may have paired new props with an old observable value
  (`resolveBlock` in `runtime/engine.ts`).
- After in-place `next(input)`, the observable retains its previous value
  until it emits again. The new value must arrive synchronously or under a
  blocking execution. `trackExecution` starts one unless the context binds
  `QueryTaskModeContext` to `deferred`. An untracked asynchronous step can
  render new props with the previous value.
- Under `deferred` mode, the block renders without suspending and the host
  shows placeholders until values arrive. Table `defer` entries that read
  `visible` join only results emitted after reading the current page
  (`DeferRows` and `joinDefers$` in `nodes/blocks/defer.ts`). A page, sort, or
  filter change shows `@element/skeleton` cells until the entry lands. A
  changed entry definition creates a new scope (`useMemoArray`) and shows
  placeholders until it lands.
- A subscription from an earlier cycle, such as `useEffect`, can receive a
  value computed during the new cycle's `compile`. Read dependent props from
  a ref that the reducer updates before compiling (`columnsRef` in
  `table_reducer.ts`).

## Runtime data in expressions

- Compile authored expressions as written. Pass runtime values such as query
  rows, list items, and result tables through context bindings that emit new
  values; embedding those values in expression JSON creates a new expression
  input and instance tree for each value.
  `ValueBinding<T>` (`runtime/context/value_binding.ts`) holds one value,
  emits a value when `set` receives a different value (`Object.is`) and
  implements `ExpressionSource`. Readers cannot write the binding.
- `useRowScopes(rows)` (`runtime/hooks/use_row_scopes.ts`) gives each row a
  `RowScope` per row index. Each scope has a `ValueBinding` per field and its
  own hooks scope. `row.compile(key, expression)` compiles an authored
  expression once per row with the fields bound as a `ScopeOverlay`.
  `row.extend` binds those fields with `@expr/raw` for a `@block/context` that
  renders a block per row. `row.field(name)` returns one field binding.
- A row at an existing index keeps its scope when its field names are unchanged
  and receives new values through its bindings. A row at a new index, or a row
  whose field names changed, gets a new scope. Readers of a field the row no
  longer has resolve it from the enclosing context. Removed row scopes are
  disposed.
- `update(rows)` sets every binding of every row in one run of the hooks
  scope's batch (see "Update batches"). An expression over several fields,
  such as an `@expr/case` on one field whose branch reads another, computes
  once from the new values of all of them.
- `scopes` keeps its identity while the row count and each row's field names
  stay the same. Memoize per-row streams on `scopes`.
  `rowScopes.combine(outputs)` combines per-row outputs like
  `combineLatest`. It holds the values that an update causes and emits once
  after the batch settles every row. Changing the row count rebuilds the
  combined stream and resubscribes outputs for remaining rows; their
  instances are kept.
- `@block/kv`, `@block/foreach`, and `@block/table` bind rows through row scopes.
  `@block/stat` passes sparkline tables to `@block/plot` through `@expr/raw`
  over a `ValueBinding`, which preserves the plot marks across refreshes.
- `@expr/raw` over an observable whose identity depends only on authored
  props is fine, such as a compiled `from` or a block's own `BehaviorSubject`.

## Hosts outside a block engine

- `evaluateExpression(options)` (`runtime/expressions/evaluate_expression.ts`)
  evaluates one root expression in an `ExpressionSlot` with `slot.evaluate()`
  and disposes the slot before it returns. Options: `context`, `registry`,
  `telemetry`, `expression`, `signal: AbortSignal | null`, and `waitForIdle`.
- It sets and evaluates the slot with `telemetry` as the active node
  telemetry context. It resolves with `{ value }` for the first value, or with
  `{ error }` for an error that `next` throws or the evaluation fails with,
  including `CompletedWithoutValueError` when an evaluation completes without
  a value.
- With `waitForIdle`, it tracks executions with `CountedExecutions` and also
  waits until none is in flight. An error that a stream delivers after its
  first value does not replace the value. Without `waitForIdle`, executions
  are not tracked.
- It rejects with an `AbortError` when `signal` aborts first. Disposing the
  slot ends the subscriptions that stages and fallbacks hold, which cancels
  query executions in flight.
- Workflow runs (`workflows/runtime/run_pipeline.ts`) pass the run's context
  and signal with `waitForIdle: true`, and classify the error themselves.
- Resource evaluation (`db/resources/evaluate_resource_value.ts`) passes
  `signal: null`, because a resources-file load is cached and shared by every
  reader of the file, and `waitForIdle: false`, because resource expressions
  start no executions. It throws the error, mapping an unregistered type to
  `UnsupportedResourceExpressionError`.
