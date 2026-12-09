# State-binding convergence — audit & migration inventory

> **Status: audit + migration plan (design, not yet implemented).** §1–11 are an
> exhaustive inventory of _where and how_ blocks and expressions hold or bind
> state today. §12–15 record the agreed decisions and the migration sequence to
> converge on the expression-based model. All decisions are locked
> ([§12](#conflict-resolution-who-registers-a-context_state-slot)); **the
> migration is complete (phases 0–6)** — the primitives (`@expr/context_state`,
> `useBindableState`, `useBindableSubject$`) plus every stateful block
> (toggle/checkbox/tabs/option, pagination/cycle, timerange/query_bar, table
> sort/pagination, drawer), with the OLD context-key hooks retired. §1–11 below
> are the original pre-migration audit (kept as the historical record).
>
> Companion: [`state-expressions.md`](./state-expressions.md) documents the
> `@expr/state` / `@expr/url_state` / `@expr/local_state` _producers_. This doc
> documents the _consumers_ — the block props that bind to them — plus all the
> other places state lives.
>
> **Later renamed.** `@block/toggle` has since become `@block/switch`, a
> multi-case segmented control (discriminant-keyed, no `selected` prop); the
> `@block/toggle` / `toggle_*.ts` references in §1–11 are the historical
> pre-rename names. `@block/tabs` input is now an external variant, so its
> `selected` sits inside the `tabs` arm (`{ "tabs": { "selected": …, "items": […] } }`);
> the binding semantics below are unchanged.

## 1. The convergence target

Today some block props take a **context-key string** with a `$` suffix
(`selected$: "theme"`); the reducer resolves that key to a `BehaviorSubject` and
gets a `[value, setter]` tuple. We want to converge on a newer style:

- the prop is named without the `$` (`selected`);
- its value is a **literal or an expression** (not a context-key string);
- if the resolved value **is a `Subject`** → the control reads from / writes to it;
- if the resolved value **is not a `Subject`** → the prop is read-only and the
  control is hidden/disabled;
- when omitted it defaults to **`@expr/state`** (in-memory).

The plumbing for this already exists — `useCompiler` preserves `Subject`
identity, `@expr/state`/`@expr/raw` produce/carry a writable `BehaviorSubject`,
and `useSubjectExpression$` compiles an expression straight to its `Subject`.
**`@block/table` already consumes state exactly this way; `useSubjectExpression$`
otherwise has zero block consumers.** The rest of the control family is still on
the context-key-string mechanism.

## 2. How "state" shows up — five patterns

"State" here means _any reactive value a block reads or drives_, not just the
state-expression family. Across the codebase it appears in five distinct shapes:

| #     | Pattern                                | What it looks like                                                                                                                         | Hooks                                                                 |
| ----- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| **A** | **Context-key string** (OLD)           | prop is a `string` naming a context key (usually `$`-suffixed); the key was seeded by an upstream `@block/context` extend of `@expr/state` | `useBindingOrState`, `useContextBinding$`, `useSubject$`              |
| **B** | **Expression → Subject** (NEW, target) | prop is an `Expression`; resolves to a `Subject` (writable) or a value (read-only)                                                         | `useSubjectExpression$` (or hand-rolled `useCompiler` + `instanceof`) |
| **C** | **Local-only**                         | a reducer-internal `BehaviorSubject`/`useState`; no prop, not externally bindable                                                          | `useState`, `useMemo(new BehaviorSubject)`                            |
| **D** | **Side-channel write**                 | no state prop; writes through a well-known context API (`FilterContext`, the `_timerange` subject)                                         | `useFilterContext`, `useTimerangeWriter`                              |
| **E** | **Read-only consumption**              | reads a well-known context binding but never writes (queries reading timerange/filters)                                                    | `queryContextStreams`, `useExpressionValue`                           |

The migration is fundamentally about collapsing **A → B**, but it must account
for C (no binding seam exists), D (not a value-holding prop — doesn't map onto
the rename), and the `$`-suffix ambiguity that B itself introduced.

## 3. The `$`-suffix is already overloaded

The `$` suffix historically meant "this prop is a context-key string"
(pattern A). But `@block/table` reused `$` for **`Expression`-typed** two-way
bindings (pattern B): `page$`, `pageSize$`, `column$`, `direction$` are all
`Expression`, resolved via `useSubjectExpression$`. So **`$` alone no longer
tells you the mechanism** — `toggle.selected$: string` (A) and
`table.column$: Expression` (B) look alike but are wired completely differently.
The migration must pick a convention (drop `$` entirely, or keep `$` to mean
"two-way bindable expression") — see [§12](#12-decisions).

---

## 4. Inventory — blocks on the OLD context-key mechanism (pattern A)

These are the **primary migration targets**. Each prop is a `ts.string()`
holding a context key; the reducer resolves it to a `BehaviorSubject`.

| Block               | State it owns/drives                               | Prop(s) — type — req?                                                                                                                              | R/W                                        | Default when omitted                                                                     | Hook                                                               | Refs                                                                                                                                                                                                                                           |
| ------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@block/toggle`     | on/off (which of `if`/`else`)                      | `selected$: string` — **required**                                                                                                                 | both                                       | required (can't omit); unset value → `false`                                             | `useBindingOrState`                                                | `toggle_schema.ts:13`, `toggle_reducer.ts:10` (since removed)                                                                                                                                                                                  |
| `@block/checkbox`   | checked boolean                                    | `checked$: string` — **required** (`ts.robject` ⇒ all required)                                                                                    | both                                       | required; unset → `false`                                                                | `useBindingOrState`                                                | [checkbox_schema.ts:10](../../../../packages/frames-schema/src/blocks/nodes/blocks/checkbox/checkbox_schema.ts), [checkbox_reducer.ts:12](../../../../packages/frames/src/shared/blocks/nodes/blocks/checkbox/checkbox_reducer.ts)             |
| `@block/tabs`       | active tab key                                     | `selected$?: string` — **optional**                                                                                                                | both                                       | `useBindingOrState(undefined)` → `useState`; falls back to first tab                     | `useBindingOrState`                                                | [tabs_schema.ts:30](../../../../packages/frames-schema/src/blocks/nodes/blocks/tabs/tabs_schema.ts), [tabs_reducer.ts:43](../../../../packages/frames/src/shared/blocks/nodes/blocks/tabs/tabs_reducer.ts)                                     |
| `@block/option`     | selected option(s) + free-text input + open(local) | `single.selected$` / `multiple.selected$: string` — **required** per variant; `input$?: string` — **optional**                                     | both (open is local)                       | `selected$` required; `input$` omitted → local `useState`; open always local             | `useBindingOrState` ×2, `useState` (open)                          | [option_schema.ts:32,51,74](../../../../packages/frames-schema/src/blocks/nodes/blocks/option/option_schema.ts), [option_reducer.ts:22](../../../../packages/frames/src/shared/blocks/nodes/blocks/option/option_reducer.ts)                   |
| `@block/cycle`      | currently-displayed single item                    | `displayed$: string` — **required**                                                                                                                | write (+ owns internal `#cycle:displayed`) | required; delegates to `@block/pagination` via internal `@expr/raw`                      | `useContextBinding$`                                               | [cycle_schema.ts:8](../../../../packages/frames-schema/src/blocks/nodes/blocks/cycle/cycle_schema.ts), [cycle_reducer.ts:24](../../../../packages/frames/src/shared/blocks/nodes/blocks/cycle/cycle_reducer.ts)                                |
| `@block/pagination` | current page + page-slice output                   | `displayed$: string` — **required** (write target); `pageIndex?: string` — **optional, NO `$`**; `pageSize?: ExpressibleNumber` (value, not a key) | `displayed$` write-only; `pageIndex` both  | `displayed$` **throws** if undeclared; `pageIndex` → local `useState`; `pageSize` → `10` | `useContextBinding$` (displayed$), `useBindingOrState` (pageIndex) | [pagination_schema.ts:11](../../../../packages/frames-schema/src/blocks/nodes/blocks/pagination/pagination_schema.ts), [pagination_reducer.ts:38](../../../../packages/frames/src/shared/blocks/nodes/blocks/pagination/pagination_reducer.ts) |
| `@block/timerange`  | active timerange                                   | `timerange$?: string` — **optional**                                                                                                               | both                                       | defaults to well-known `_timerange` key                                                  | `useContextBinding$`, `useBehaviorSubject`                         | [timerange_schema.ts:6](../../../../packages/frames-schema/src/blocks/nodes/blocks/timerange/timerange_schema.ts), [timerange_reducer.ts:18](../../../../packages/frames/src/shared/blocks/nodes/blocks/timerange/timerange_reducer.ts)        |
| `@block/query_bar`  | (delegates timerange to child)                     | `timerange$?: string` — **optional** (forwarded to `@block/timerange`)                                                                             | forwarded                                  | forwarded as `undefined`; `search$` was **removed** (now FilterContext)                  | none directly                                                      | [query_bar_schema.ts:14](../../../../packages/frames-schema/src/blocks/nodes/blocks/query_bar/query_bar_schema.ts), [query_bar_reducer.ts:18](../../../../packages/frames/src/shared/blocks/nodes/blocks/query_bar/query_bar_reducer.ts)       |

Reducer-only hook count: `useBindingOrState` → toggle, checkbox, tabs, option,
pagination. `useContextBinding$` → cycle, pagination (`displayed$`), timerange.

## 5. Inventory — blocks already on the NEW Expression→Subject mechanism (pattern B)

| Block                       | State                   | Prop(s) — type                                                             | Mechanism                                                                                                                                                                   | Default                                                            | Refs                                                                                                                                                                                                                    |
| --------------------------- | ----------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@block/table` (sort)       | sort column + direction | `sort.column$?`, `sort.direction$?`: `Expression`                          | `useSubjectExpression$`; each defaults to its own `@expr/state(undefined)`                                                                                                  | read-only gate via `sort.enabled: ExpressibleBoolean`              | [table_schema.ts:94](../../../../packages/frames-schema/src/blocks/nodes/blocks/table/table_schema.ts), [table_reducer.ts:449](../../../../packages/frames/src/shared/blocks/nodes/blocks/table/table_reducer.ts)       |
| `@block/table` (pagination) | page index + page size  | `overflow.pagination.page$?`, `pageSize$?`: `Expression`                   | `useSubjectExpression$`; default `@expr/state(0)` / `@expr/state(10)`                                                                                                       | —                                                                  | [table_schema.ts:41,47](../../../../packages/frames-schema/src/blocks/nodes/blocks/table/table_schema.ts), [table_reducer.ts:549](../../../../packages/frames/src/shared/blocks/nodes/blocks/table/table_reducer.ts)    |
| `@block/drawer`             | open/closed             | tuple slot `[Expression, props]` — first element is the open-state binding | **hand-rolled** `useCompiler` + `useObservable` + `createStateSetter`; throws `BlockDrawerSubjectError` on non-`BehaviorSubject` (does **not** use `useSubjectExpression$`) | activator (button/table-row `click`) prepends the expr; no default | [drawer_schema.ts:36](../../../../packages/frames/src/shared/blocks/nodes/blocks/drawer/drawer_reducer.ts), [drawer_reducer.ts:18](../../../../packages/frames/src/shared/blocks/nodes/blocks/drawer/drawer_reducer.ts) |

`@block/table` is the reference implementation for the target style. `@block/drawer`
is "pattern B by hand" — already Expression-valued and read/write, but bespoke
and still throwing on non-Subject (the opposite of the desired read-only fallback).

## 6. Inventory — local-only state (pattern C) and side-channel writers (pattern D)

**Pattern C — no external binding seam exists** (migrating these means _adding_
optional `Expression` props that don't exist today):

| Block                       | Local state                                              | Backing                                                     | Refs                                                                                                                 |
| --------------------------- | -------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `@block/button`             | activation/expanded boolean (drives `click` triggerable) | `useMemo(new BehaviorSubject(false))`                       | [button_reducer.ts:26](../../../../packages/frames/src/shared/blocks/nodes/blocks/button/button_reducer.ts)          |
| `@block/accordion`          | set of expanded panel keys                               | `useState(initialOpen)` (shaped by `multiple?`)             | [accordion_reducer.ts:65](../../../../packages/frames/src/shared/blocks/nodes/blocks/accordion/accordion_reducer.ts) |
| `@block/option` (open)      | dropdown open/closed                                     | `useState(false)`                                           | [option_reducer.ts](../../../../packages/frames/src/shared/blocks/nodes/blocks/option/option_reducer.ts)             |
| `@block/table` (row detail) | expanded row index + clicked-row snapshot                | internal `BehaviorSubject(false)` / `BehaviorSubject(null)` | [table_reducer.ts:291](../../../../packages/frames/src/shared/blocks/nodes/blocks/table/table_reducer.ts)            |

**Pattern D — write through a well-known context API, no value-holding prop**
(these do _not_ map onto the `selected$ → selected` rename):

| Block                 | Writes                                                                                                      | Channel                                            | Refs                                                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `@block/search`       | a `Filter` (search text)                                                                                    | `FilterContext.set()`                              | [search_reducer.ts:57](../../../../packages/frames/src/shared/blocks/nodes/blocks/search/search_reducer.ts)                   |
| `@block/field_filter` | a `Filter` (selected field values); internally extends `selected`/`input` keys for an inner `@block/option` | `FilterContext.push()` + internal `@block/context` | [field_filter_reducer.ts:35](../../../../packages/frames/src/shared/blocks/nodes/blocks/field_filter/field_filter_reducer.ts) |
| `@block/crosshair`    | a committed time range (on brush)                                                                           | `useTimerangeWriter` → the `_timerange` subject    | [crosshair_reducer.ts:29](../../../../packages/frames/src/shared/blocks/nodes/blocks/crosshair/crosshair_reducer.ts)          |

## 7. Inventory — pure display / layout / control-flow (no state)

No UI state owned or driven; resolve expressible props and lay out children.
Listed for completeness (the migration can skip them): `@block/box`,
`@block/row`, `@block/column`, `@block/stack`, `@block/grid`, `@block/panel`,
`@block/page` (but it injects `@block/crosshair`), `@block/layers`,
`@block/fragment`, `@block/foreach` (per-iteration child context — data-derived, not
UI state), `@block/use`, `@block/frame`, `@block/channel`, `@block/case`
(control-flow), `@block/link` (navigation), `@block/plot`, `@block/treemap`
(`onLeafClick` declared but unwired), `@block/graph` (`onNodeClick` unwired),
`@block/waterfall`, `@block/stat`, `@block/range_stat`, `@block/progress`,
`@block/badge`, `@block/text`, `@block/md`, `@block/code`, `@block/icon`.

## 8. Inventory — expressions, by state role

The migration's "resolve expression → Subject? writable : read-only" rule
composes through expressions only where `Subject` identity survives. Whether it
survives is decided by **`useCompiler`** ([use_compiler.ts](../../../../packages/frames/src/shared/blocks/runtime/hooks/use_compiler.ts)):
an instance whose `output$` is a `Subject` keeps it; any other output (even a
`.pipe()` with no operators) is returned as the slot's output and is read-only.

| Role                                                      | Expressions                                                                                                                                                                                                                 | Writable output?                             |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **STATE-FACTORY** (creates a writable `BehaviorSubject`)  | `@expr/state`, `@expr/local_state`, `@expr/url_state`                                                                                                                                                                       | **yes**                                      |
| **IDENTITY-PRESERVING** (forwards a Subject unwrapped)    | `@expr/raw`, `@expr/case` (selected branch), `@expr/context` (inner body), `@expr/use` (resolved template)                                                                                                                  | **yes, iff the inner resolves to a Subject** |
| **COLLAPSES to read-only**                                | `@expr/pipeline` (trailing `.pipe(abortableShareReplay())`), `@expr/get`, `@expr/get_context` (`switchAll` reads values, not the subject)                                                                                   | no                                           |
| **COMPUTED / read-only**                                  | `@expr/resolve`, `derive`, `scalar`, `cel`, `combine_latest`, `concat`, `filter`, `map`, `object`, `data_table`, `densify`, `handlebars`, `json_parse`, `literal`, `timerange`, `_fn`, all `query` variants, `autocomplete` | no                                           |
| **READS-CONTEXT** (read-only output, but state-dependent) | `get`, `get_context`, `cel`, `handlebars`, `switch` (discriminant), `query`/`range_query`/`timeseries_query`/`unbound_query`, `autocomplete`                                                                                | no                                           |

`@expr/state` vs `url_state` vs `local_state`: see
[`state-expressions.md`](./state-expressions.md) — same `BehaviorSubject` output,
differing only in medium (in-memory / URL / `localStorage`). `local_state` &
`url_state` share `ProjectedState`, which keeps one subject per instance.

**`@expr/pipeline` loses writable state:** its trailing
`abortableShareReplay()` turns even an `@expr/state` head into a read-only value.
The `raw`/`switch`/`context`/`use` passthroughs preserve `Subject` identity by
avoiding `.pipe()`. Adding an operator to one of them would break two-way
binding through that expression.

## 9. Well-known context keys (state not carried by a `$`-prop)

| Key          | Constant / decl                                                                                                            | Type                                                                  | Producers (write)                                                                                                                         | Consumers (read)                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `_timerange` | `TimerangeContext` — [timerange_context.ts:16](../../../../packages/frames/src/shared/blocks/runtime/timerange_context.ts) | `BehaviorSubject<Timerange>`                                          | seeded at root (`@expr/url_state{codec:timerange}` or `@expr/state`+`@expr/timerange`); written by `@block/timerange`, `@block/crosshair` | `@block/timerange`, `use_timerange.ts` hooks, `@expr/autocomplete`, all `query` variants |
| `_filter`    | `FilterContext` — [filter_context.ts](../../../../packages/frames/src/shared/blocks/runtime/filter_context.ts)             | `FilterAPI` object (carries its own `BehaviorSubject<FilterEntry[]>`) | `@block/filter_context` (publishes scoped API); mutated by `@block/field_filter`, `@block/search`, `@block/filter_bar`                    | `@expr/query` family, `@block/field_filter`/`search`/`filter_bar`/`filter_context`       |

`_filter` is **not** a plain `Subject` binding — it's a `FilterAPI`: an
identity-keyed collection (`add` returns a handle; `update`/`remove` name one
entry) plus `ownEntries$`/`allFilters$`, injected via `@expr/literal` to
preserve object identity. It does not fit the "key → Subject" model and will not
fit "expression → Subject" either; it needs its own consideration. Note the
collection is deliberately not a settable value — several blocks contribute to
one scope concurrently, and any "replace the whole list" verb lets one clobber
another (which is exactly what the previous `push`/`set` pair did).

---

## 10. Runtime primitives & the Subject-detection seam

The hooks the migration touches:

| Hook                                  | Returns                | On non-Subject / absence                                    | Serves               |
| ------------------------------------- | ---------------------- | ----------------------------------------------------------- | -------------------- |
| `useBindingOrState(maybeKey: string)` | `[value, setter]`      | key absent → local `useState(undefined)`                    | OLD (string key)     |
| `useContextBinding$(key)`             | `BehaviorSubject`      | **throws** if undeclared or computed                        | OLD                  |
| `useSubject$(key)`                    | `Subject \| undefined` | **undefined** if absent; **throws** if bound to non-Subject | OLD-ish (write side) |
| `useSubjectExpression$(expr)`         | `Subject`              | **throws** if not a Subject; no default                     | NEW (target seed)    |
| `useBehaviorSubject(subject$)`        | `[value, setter]`      | — (adapter)                                                 | both                 |
| `useState(initial?)`                  | `[value, setter]`      | —                                                           | in-memory            |
| `useExpressionValue(expressible)`     | `AsyncValue<T>`        | read-only, no write side                                    | the read-only half   |

`createStateSetter(get, set)` ([use_state.ts:16](../../../../packages/frames/src/shared/blocks/runtime/hooks/use_state.ts))
is mechanism-agnostic — it only needs a get/set pair. The divergence is entirely
_upstream_ in how the subject/value is obtained.

**Subject-detection sites** (the `instanceof Subject` / `instanceof BehaviorSubject`
checks). The migration wants non-Subject → read-only fallback; today most of
these **throw**:

| Site                                                                                                                      | Check                        | On non-Subject                                                   |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------- |
| [use_subject.ts:36](../../../../packages/frames/src/shared/blocks/runtime/hooks/use_subject.ts) (`useSubject$`)           | `instanceof Subject`         | **THROWS**                                                       |
| [use_subject.ts:66](../../../../packages/frames/src/shared/blocks/runtime/hooks/use_subject.ts) (`useSubjectExpression$`) | `instanceof Subject`         | **THROWS**                                                       |
| `use_context_binding.ts:26` (since removed)                                                                               | `instanceof BehaviorSubject` | **THROWS**                                                       |
| [drawer_reducer.ts:21](../../../../packages/frames/src/shared/blocks/nodes/blocks/drawer/drawer_reducer.ts)               | `instanceof BehaviorSubject` | **THROWS** (`BlockDrawerSubjectError`)                           |
| [context.ts:95](../../../../packages/frames/src/shared/blocks/runtime/context/context.ts) (`setBindingValue`)             | `instanceof BehaviorSubject` | **THROWS** (`ContextSetComputedError`)                           |
| [use_compiler.ts:138](../../../../packages/frames/src/shared/blocks/runtime/hooks/use_compiler.ts)                        | `instanceof Subject`         | no throw — **preserves identity** (the enabling mechanism)       |
| [use_extended_values.ts:43](../../../../packages/frames/src/shared/blocks/nodes/blocks/context/use_extended_values.ts)    | `instanceof BehaviorSubject` | no throw — passes subject through, else `abortableShareReplay()` |

The two **non-throwing** idioms (`use_compiler.ts:138`, `use_extended_values.ts:43`)
are the model for what the read-only fallback should do.

## 11. Gaps the migration must close

1. **No non-throwing "Subject-or-read-only" resolver hook.** The closest,
   `useSubjectExpression$`, throws on non-Subject and returns a bare `Subject`
   (not `[value, setter]`). The needed primitive: compile an expression →
   subscribe via `useObservable` for the read value regardless of Subject-ness →
   check `instanceof Subject` **without throwing** → return `[value, setter?]`,
   where the setter is absent (read-only) when the result isn't a Subject.

2. **Default-to-`@expr/state` wrapping isn't reusable.** It exists only inside
   `@block/context` ([use_extended_values.ts:32](../../../../packages/frames/src/shared/blocks/nodes/blocks/context/use_extended_values.ts),
   wraps a bare primitive as `{ '@expr/state': { defaults } }`). The new hook
   needs to fold this in: literal/omitted → wrap as `@expr/state`.

3. **No read-only signal reaches the element layer.** Element schemas always
   carry a setter (e.g. `ElementCheckboxInput.setChecked: StateSetter<boolean>`,
   [checkbox_schema.ts:42](../../../../packages/frames-schema/src/blocks/nodes/blocks/checkbox/checkbox_schema.ts)).
   There is no `readOnly`/`disabled` representation. The new hook must return
   `setter | undefined` (or a flag) and every control element/component must
   learn to hide/disable when the write handle is absent.

4. **Prop type + name changes across the control family.** Five reducers
   (toggle, checkbox, tabs, option, pagination) and their schemas move from
   `prop$: ts.string()` + `useBindingOrState` to `prop: Expression` + the new
   hook. Decide the naming convention (drop `$`, or keep `$` to mean
   "two-way bindable", matching `@block/table`).

5. **Pattern-C blocks have no binding seam.** button, accordion, option(open),
   table(row detail) hold local state with no prop. Externalizing them means
   _adding_ new optional `Expression` props.

6. **Pattern-D and `_filter` don't fit the rename.** search/field_filter/crosshair
   write through APIs, not value props; `_filter` is a `FilterAPI`, not a
   `Subject`. These need separate decisions, not a mechanical `$`-drop.

7. **`@block/drawer` should fold into the shared hook.** It is bespoke
   pattern B today; once the non-throwing resolver exists, drawer should use it
   (and its activator-prepends-the-expr tuple convention reconsidered).

8. **Write-path throw in `Context.setBindingValue`** ([context.ts:95](../../../../packages/frames/src/shared/blocks/runtime/context/context.ts)).
   The new hook writes via the Subject's own `.next` (like drawer/`useBehaviorSubject`),
   bypassing this path — but any remaining OLD string-key write path keeps the throw.

## 12. Decisions

- **Drop `$` everywhere.** Every state prop loses the suffix and changes meaning:
  from a context-key `string` to an `Expressible<T>` (literal or expression).
  `@block/table`'s `page$`/`pageSize$`/`column$`/`direction$` are renamed too
  (they're already Expression-typed, so this is a pure rename).
- **Leave the filter API alone.** `_filter` / `FilterContext` and its writers
  (`@block/search`, `@block/field_filter`, `@block/crosshair`) stay as-is. They
  don't fit the "expression → Subject" model and are out of scope.
- **Local-only blocks stay local.** `@block/button`, `@block/accordion`,
  `@block/option` (open), `@block/table` (row detail) keep their internal state;
  no bindable props added until a use case demands it.
- **No back-compat** (per AGENTS.md): all frame definitions in `@frames`, packs,
  `@noemata/docs`, and examples are migrated in-place when prop names/types change.

### The state-expression family — memory / context / medium

`@expr/state` does **not** gain a reference. Instead the family splits by _where
the value lives_; each member produces a writable `BehaviorSubject`:

| Expression            | Lives in          | `key`                   | Shared?             |
| --------------------- | ----------------- | ----------------------- | ------------------- |
| `@expr/state`         | memory, anonymous | —                       | no — local only     |
| `@expr/context_state` | a context slot    | **required**            | yes, by context key |
| `@expr/local_state`   | `localStorage`    | required (storage slot) | per origin          |
| `@expr/url_state`     | URL query         | required (param)        | per tab             |

`key` now reads consistently across the family — "the name of this state in its
medium" (context key / storage key / URL param). `@expr/state` is the one member
with no medium, hence no key. Control props default to `@expr/state` (in-memory);
shared writable state is `@expr/context_state`.

```jsonc
{ "@expr/state": false }                              // local in-memory
{ "@expr/context_state": { "key": "_timerange" } }    // bind to a shared context slot (writable)
```

`@expr/context_state` resolves its `key` and, like any prop: bound to a `Subject`
→ writable; bound to a computed value → read-only; absent → (decision below).
`@block/timerange`'s `timerange` prop defaults to
`{ "@expr/context_state": { "key": "_timerange" } }`. `@expr/get_context` stays
read-only and untouched — it reads context _values_; `@expr/context_state`
resolves the _Subject_.

### Conflict resolution: who registers a `context_state` slot?

When the same `key` is referenced in several places, how does the slot come to
exist? Two models:

- **(1) First-wins (implicit registration).** `@expr/context_state{key,defaults}`
  is find-or-create: the first reference to evaluate registers the subject; the
  rest bind to it.
- **(2) Explicit parent (declare-then-reference) — recommended.** A
  state-creating expression (`@expr/state` / `@expr/local_state` /
  `@expr/url_state`) is **registered at a chosen ancestor** via a `@block/context`
  extend; `@expr/context_state{key}` only _references_ it. Creation and reference
  are distinct nodes.

|                           | First-wins                                                                                                                                      | Explicit parent                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Boilerplate**           | none — reference and go                                                                                                                         | a `@block/context` ancestor per shared slot                                                          |
| **Scope**                 | implicit — wherever the first eval lands, or forced global                                                                                      | deliberate — the subtree under the declaring `@block/context`; shadowing works like any key          |
| **Determinism**           | order-dependent: which reference wins (and whose `defaults`) depends on eval order                                                              | deterministic: the slot exists in a lexical scope or it doesn't                                      |
| **Collisions**            | two unrelated blocks picking the same name silently share state                                                                                 | a reference to an undeclared key errors/degrades — sharing is intentional                            |
| **Defaults / medium**     | each reference restates `defaults`; medium ambiguous (who picks URL vs memory?)                                                                 | declared once; switch memory↔URL by editing one node, references unchanged                           |
| **Registrar (impl)**      | `@expr/context_state` becomes a _second_ registrar with no well-defined target context (current = fragile; root = the rejected global registry) | `@block/context` stays the _sole_ registrar and lifecycle owner — existing machinery, no refcounting |
| **Lifecycle (impl)**      | unclear: slot dies with its creator (others lose state) or leaks? needs reference counting                                                      | owned by the declaring `@block/context`; completes on unmount, as today                              |
| **`context_state` shape** | needs `key` + `defaults` (+ schema)                                                                                                             | `key` only — a pure reference                                                                        |

**Decision: explicit parent (2).** Deterministic, reuses the single-registrar
context lifecycle, makes scope and medium deliberate, and keeps consumers
medium-agnostic (a `context_state` reference doesn't care whether the slot is
memory/URL/localStorage-backed — switch it at the declaration). First-wins' only
advantage is zero-boilerplate sharing, paid for with action-at-a-distance
coupling, order-dependent defaults, and a registration scope whose only
predictable form is the global registry the model explicitly rejects.

**Decision: an undeclared `key` throws `ContextKeyNotFoundError`** (implemented:
`@expr/context_state` resolves through `context.get`, which throws on an
undeclared key). An explicit "I want shared state X" that isn't declared is a
bug; the prop-level default (`useBindableState` → `@expr/state`) already covers
the "no binding at all" case gracefully. A `key` that _is_ declared but bound to
a computed (non-`Subject`) value resolves read-only rather than throwing.

---

## 13. New primitives

1. **`useBindableState<T>(input: Expressible<T> | undefined, fallbackSeed): [T, StateSetter<T> | undefined]`**
   — the one hook the whole control family converges on. It:
   - defaults an omitted `input` to `@expr/state(fallbackSeed)` (writable in-memory);
   - compiles `input` and reads its current value via `useObservable` regardless
     of Subject-ness;
   - checks `instanceof Subject` **without throwing** (model on
     [use_compiler.ts:138](../../../../packages/frames/src/shared/blocks/runtime/hooks/use_compiler.ts) /
     [use_extended_values.ts:43](../../../../packages/frames/src/shared/blocks/nodes/blocks/context/use_extended_values.ts));
   - returns `[value, createStateSetter(...)]` when writable, `[value, undefined]`
     when read-only.
   - Consequence: a bare literal (`selected: false`) compiles to `@expr/literal`
     → not a Subject → **read-only** (disabled control showing `false`). To get a
     writable seeded control, author `{ "@expr/state": false }` (or omit the prop).
     It supersedes `useBindingOrState`, the `useContextBinding$` control usage, and
     `useSubjectExpression$` (which throws and returns a bare Subject).

2. **New `@expr/context_state` expression** (`key` required) — the serializable,
   writable reference to a shared context slot (see
   [§12](#the-state-expression-family--memory--context--medium)). `@expr/state`
   stays in-memory-only; `@expr/get_context` stays read-only — both untouched.

3. **Read-only signal at the element layer.** Element schemas change their setter
   to optional: `setChecked?: StateSetter<boolean>` (etc.). The control component
   ([apps/noemata-app/src/browser/components/elements/](../../../../apps/noemata-app/src/browser/components/elements)
   `<block>/<block>_component.tsx`) renders disabled when the setter is absent.
   Define this once as a shared convention (`setX === undefined ⇒ read-only`).

## 14. Migration sequence

Each phase is independently shippable and `pnpm all`-green.

- **Phase 0 — primitives. ✅ DONE.** Shipped:
  [`@expr/context_state`](../../../../packages/frames/src/shared/blocks/nodes/expressions/context_state/context_state_compiler.ts)
  (`key` required; resolves + Subject-preserving a context binding, throws
  `ContextKeyNotFound` on an undeclared key, read-only on a computed value;
  registered in the compiler map, registry, and `Expression` union) and
  [`useBindableState`](../../../../packages/frames/src/shared/blocks/runtime/hooks/use_bindable_state.ts)
  (`Expressible` → `[value, setter?]`; omitted → `@expr/state`, literal →
  read-only, `Subject` → writable). Tested both; `pnpm all` green. The
  optional-setter **element** convention is deferred to Phase 1, where the first
  control element gets a concrete read-only/disabled rendering. No block migrated.
- **Phase 1 — simple controls. ✅ DONE.** `@block/toggle` (`selected$→selected`),
  `@block/checkbox` (`checked$→checked`), `@block/tabs` (`selected$→selected`),
  `@block/option` (`selected$→selected`, `input$→input`). Each prop is now an
  optional `Expressible<T>` resolved by `useBindableState` (omitted → writable
  `@expr/state`; literal/computed → read-only). Element setters became optional
  and the components disable when absent (toggle/checkbox/option) or disable the
  triggers (tabs). `@block/field_filter`'s internal `@block/option` wiring moved
  to `@expr/context_state` (the filter API itself is untouched). All consuming
  frames, examples, stories, and READMEs migrated to
  `{ "@expr/context_state": { "key": … } }`.
- **Phase 2 — pagination + cycle (coupled). ✅ DONE.** `@block/pagination`:
  `displayed$→displayed` (now an `Expression` resolved by `useSubjectExpression$`
  — the write-only output sink), `pageIndex→page` (an `Expressible<number>`
  resolved by `useBindableState`, also fixing the missing-`$` inconsistency);
  `pageSize` stays an `ExpressibleNumber`. `onPageChange` is optional (navigation
  disables when `page` is read-only). `@block/cycle`: `displayed$→displayed`; its
  internal `@block/pagination` now references `#cycle:displayed` via
  `@expr/context_state`. All consumers (the pagination story, `traces.json`, the
  README) migrated to `@expr/context_state`.
- **Phase 3 — timerange + query_bar. ✅ DONE.** `@block/timerange`
  `timerange$→timerange` — an `Expressible<Timerange>` resolved by
  `useBindableState`, defaulting to `{ "@expr/context_state": { "key":
"_timerange" } }` (the shared, seeded slot). The picker value stays required
  (an empty binding throws); a read-only binding yields no setter and the picker
  can't be opened. `@block/query_bar` forwards the renamed `timerange`. The
  shared `expressibleTimerangeSchema` is exported from `timerange_schema.ts` and
  reused by `query_bar` (single def). Added a `@block/timerange` reducer test.
- **Phase 4 — table (rename). ✅ DONE.** `page$→page`, `pageSize$→pageSize`,
  `column$→column`, `direction$→direction`. Switched from `useSubjectExpression$`
  (which throws on a non-`Subject`) to a new **`useBindableSubject$`** — the
  table's reactive query pipeline needs each binding as an _observable_ (for its
  `combineLatest` slice/sort/count streams), not a snapshot, so it returns
  `[value$, setter?]` (and `useBindableState` now builds on it). A read-only
  binding (literal/computed) yields no setter: sort headers go inert (the
  indicator still shows) and pagination navigation disables, instead of throwing.
- **Phase 5 — drawer. ✅ DONE.** Folded the hand-rolled compile +
  `instanceof BehaviorSubject` + `createStateSetter` into `useBindableState`. The
  open-state binding is **write-required** — a drawer must be able to close
  itself, so (unlike the controls' read-only degrade) it keeps throwing
  `BlockDrawerSubjectError` when the activator-supplied binding isn't writable.
  Because `setOpen` is then guaranteed present, the element schema and component
  are unchanged. No author-facing API change (the open-state is a
  tuple slot the activator prepends, never a `$`-prop).
- **Phase 6 — consumers, retirement, docs. ✅ DONE (absorbed into earlier
  phases).** `@block/field_filter`'s internal `@block/option` wiring moved in
  Phase 1; every frame/example/story/test/README migrated in its own phase.
  `useBindingOrState` was deleted in Phase 2; `useContextBinding$` and
  `useBehaviorSubject` (fully unused, not just the control path) in Phase 3.
  `useSubject$` (timerange-context reads → crosshair/autocomplete) and
  `useSubjectExpression$` (write-only sinks → pagination/cycle `displayed`) both
  retain real consumers and stay. `state-expressions.md` and the block READMEs
  are updated; the dashboard-authoring guides don't reference these props.

## 15. Validation & risks

- **Validation:** per-reducer unit tests (writable Subject vs literal → read-only);
  `noemata validate` / online validation over migrated frame defs; headless
  live-render for timerange (shared `_timerange`) and table (sort/pagination).
- **Risk — `@expr/context_state` identity / re-bind.** It must return the inner
  `Subject`, not `.pipe()` it, or `useCompiler` collapses it to read-only.
  Returning the Subject directly also drops the `switchAll()` re-bind layer
  `@expr/get_context` uses; fine for stable state slots, but verify nothing
  rebinds a `key` to a new
  subject mid-life.
- **Risk — silent read-only.** Once a prop-level non-Subject degrades instead of
  throwing, a typo becomes a silently disabled control. Consider a dev-mode
  warning when a control resolves read-only. (`@expr/context_state` with an absent
  key is the explicit case — see §12 absent-key sub-decision.)
- **Risk — `@expr/pipeline` collapse.** Authors who wrap an `@expr/state` in a
  pipeline lose writability silently ([§8](#8-inventory--expressions-by-state-role)).
  Out of scope to fix, but worth a documented gotcha.
- **No `$` left behind:** `@block/foreach` per-iteration isolation is preserved
  (`@expr/state` already yields an independent subject per child context).
