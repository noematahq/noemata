# Frame overrides — layered customization of integration frames

> **Status: in progress. Phase 0 landed (#440); Phase 1 landed; Phase 2 landed;
> Phases 3–4 are design.** Some names below (for example `diffFrameDefinition`,
> `mergeContributions`, and `fetchPageDocument`) belong to the design and do
> not exist in the code. §2 records the locked decisions; §3–§8 specify each
> phase. The phases are independently shippable and deliberately ordered so the
> view-schema work ([§3](#3-phase-0--the-view-becomes-keyed)) lands on its own
> merits before any merge machinery exists.
>
> **The `.local` overlay layer of Phase 1 is removed.** A base file takes one
> overlay layer, `.overrides`. A local file is a file of its own under a local
> path and never merges into a shared file; see
> `dev-docs/workspaces-and-releases.md`. The `.local` layer in §2 (D3) and §6
> describes the design as it was specified, not the current store.
>
> Companion reading: `install_frame_packs.ts` (the pack installer this design
> re-aims), `local_path.ts` (the `.local` convention it builds on), and
> `notebook_merge.ts` (the repo's only prior structural merge, whose
> "agent-as-batch-writer, diff-and-rebase" stance this design follows).
>
> **The base cache from Phase 3 (§8.1) ships as part of the pack install** that
> `noemata integration reinstall` runs. The pack install keeps the
> retained base but defers `diffFrameDefinition` and structural adopt (§8.2), so
> divergence is detected and reported rather than merged. The `.overrides` layer
> is the user layer the pack install leaves alone. The installer plans the union
> of source files and recorded-base files (`planFramePack`) without enumerating
> the install directory, so an `*.overrides.*` sibling is not classified,
> overwritten, or pruned.

## 1. The problem

A user who wants to change one stat on a shipped integration dashboard cannot
edit a pack file safely. After an install records the pack's base,
`writePackFile` compares sha256 and overwrites mismatches, so a local edit is
clobbered without warning. A pack with no recorded base is adopted as-is.

The other path — "don't edit packs, extend them via `@block/use` /
`@expr/use`" (`install_frame_packs.ts:64-68`) — is a **fork of the composition
point, not a modification**. To retitle one stat you copy the whole tab template,
and from then on you own it: upstream improvements never reach you. There is no
frame-level `extends`.

Two facts make a better answer cheap:

1. **Nothing addresses frames positionally.** JSON pointers are _computed_ by
   walking parsed JSON (`SourceLocatableDocument.getPointer`), never written as
   path literals. Validation pointers derive from `instanceLocation`. So
   reshaping arrays into records costs nothing downstream.
2. **Both naming conventions already exist.** `*.local.*` is unversioned by
   convention (`local_path.ts`); `*.overrides.*` is the established versioned
   layering token — today only for service config (`server.overrides.yml`,
   `zz-overrides.xml`), reserved deliberately so `.local` could mean
   "non-versioned user file".

## 2. Decisions (locked)

| #   | Decision                                                                                                                                                      | Rationale                                                                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Explicit, hand-authored override documents** (`FrameDefinitionOverride`, `ViewDefinitionOverride`, …) — not a mechanically derived deep-partial.            | Merge rules are _declared per field_, readable in one table, and typed by `ts.exact`. A derived deep-partial buys generality we don't want and drags in a JSON-Schema transform, `oneOf`→`anyOf` rewriting, and null-wrapping every property.                 |
| D2  | **No blind recursion.** The merge walks fields we chose, by rules we wrote.                                                                                   | A generic recursive merge silently invents semantics for every future schema addition. Explicit rules fail loudly when something new needs a decision.                                                                                                        |
| D3  | **Layer order: base ⊕ overrides ⊕ local.** `.overrides` merges first; `.local` wins.                                                                          | `.overrides` is the team's committed intent; `.local` is the individual's, and the individual should win on their own machine.                                                                                                                                |
| D4  | **Keyed things merge; trees replace.** `view.tables`, `view.imports`, `view.with`, `templates.blocks`/`.expressions` merge by key. `page` replaces wholesale. | The view is a keyed semantic layer — merging it is well-defined. The page is a tree with no stable identity at every node; merging it means inventing array semantics. Replace at a _declared seam_ instead ([§4.3](#43-the-consequence-seams-are-declared)). |
| D5  | **`scope.params` cannot be overridden.** `scope.where` and `scope.inherit` replace their base values.                                                         | `scope.params` declares the frame's `{Name}` path segments. `scope.where` filters rows. `scope.inherit` controls whether child frames inherit the scope.                                                                                                      |
| D6  | **Divergence is adopted, not reverted.**                                                                                                                      | Editing the file in place is the natural act for users and agents alike. Fighting it loses; capturing it wins. Read-only is the degenerate fallback when adoption is declined.                                                                                |
| D7  | **No CRDT / Yjs / opaque patch log as the stored representation.**                                                                                            | Yjs here is an in-memory editor buffer only (`editable_file_handle.ts`); `notebook_merge.ts` explicitly chose 3-way structural merge over CRDT. A patch log is unreviewable, undiffable, uncommittable — it breaks "everything is a file".                    |
| D8  | **Merge at the frame parse boundary**, not the generic workspace `read` seam.                                                                                 | The merge is schema-aware, so it belongs where frame knowledge lives. Keeps the editor honest: it opens real files; only the _render_ sees the merge.                                                                                                         |

## 3. Phase 0 — the view becomes keyed

> **Landed as #440.** The shape below is what shipped, with one refinement the
> implementation surfaced: `where` / `with` / `disable_auto_scope` are hoisted
> into a shared `ViewSource` base that both `ViewTableDefinition` and
> `ViewImportDefinition` extend. `tables` is required (an import-only view writes
> `"tables": {}`); `imports` entries carry `tables?: string[]`, `params?`, and the
> `ViewSource` fields, but not `timestamp`.

Independently justified; ships alone. Two changes that only make sense together.

### 3.1 What the view actually compiles to

Not a union and not a join: **each view table becomes its own CTE**, and blocks
select one by name. `collectContributions` (`compile_view.ts:100-129`) walks
`view.tables` into a flat `TableContribution[]`; `mergeContributions`
(`merge_contributions.ts:25-42`) groups them **by physical table name**; the query
compiler emits one CTE per group (`compile_common_expressions.ts:248-273`).

Three things fall out of reading that code:

- `view.tables` is **already a keyed collection whose key lives inside each
  element** — the compiler's own output is `Map<string, ViewTableBinding>`. The
  array is vestigial.
- `from: { frame }` is **not a table**. It's a _splice_: `visitFrameImport`
  (`compile_view.ts:132-189`) recurses into the child's view and inlines its
  contributions. One entry can expand to five tables. It has no business living
  in a collection called `tables`.
- **The map key and the physical table are the same string today**, and that
  conflation is the thing to undo. The compiler names each CTE after the physical
  table (`from: '{table:Identifier}', parameters: { table: tableName }`), and
  `tableName` is _also_ the projection name blocks reference. So there is no alias
  layer — the physical name leaks all the way out to `@block/*` `from` props
  (~300 references across shipped frames: `otel_metrics_sum` 113×, `otel_traces`
  61×, `otel_logs` 40×).

### 3.2 Split `tables` from `imports`; the key becomes a real alias

```jsonc
"view": {
  "imports": {
    // key = frame name. `tables` filters which of the child's CTEs to splice in.
    "@clickhouse/views/parts": { "tables": ["parts", "part_events"] }
  },
  "tables": {
    // key = CTE alias — the handle blocks reference. `table` (physical) defaults to the key.
    "otel_logs": { "with": { "Sev": "SeverityText" } },
    "errors": { "table": "otel_logs", "where": "SeverityText = 'ERROR'" }
  }
}
```

This drops the `{table} | {frame}` external variant entirely: **the variant is now
which field you're in**, not a discriminator parsed out of a key — which is what
lets both records key cleanly without any `@`-prefix magic.

**The alias is the handle, decoupled from the physical table.** The key is the CTE
alias blocks reference; `table` names the physical source. The compiler is changed
to emit `WITH errors AS (SELECT … FROM otel_logs …)` — CTE named by alias,
physical table in the `FROM`. `ViewTableBinding` gains a `table` (physical) field;
the `Map` key is the alias; `compile_common_expressions.ts` reads `binding.table`
for the `from` parameter instead of reusing the key. The physical name now lives
only inside a view-table entry and inside its CTE's `FROM` — it never reaches a
block. One namespace of aliases, authored in one place.

**Blocks reference the alias, and rewriting the ~300 existing `from` props to
match is in scope** — it is a mechanical rename, not a design constraint to
engineer around. Two things keep it tractable:

- **`table` defaults to the key.** The 20 single-table frames migrate to
  `{"otel_logs": {}}` with the alias coinciding with the physical name, so their
  block refs are already correct — the rename only touches frames that adopt a
  _distinct_ alias (or gain a second view of one table, like `errors` above).
- **No shipped view has two entries on the same physical table** (verified across
  all 35 frames: 68 entries, 0 duplicate physical tables), so aliases are
  representable today with no data loss.

**The one duplicate frame ref is a bug this fixes.**
`clickhouse/frames/tables/{Database}/{Table}/index.frame.json` imports
`@clickhouse/views/storage` **six times**, once per table, because `frameRef.table`
is singular. Keying imports by frame name collapses those six entries into one with
a `tables: [...]` list — and `compile_view.ts:169` already does
`castArray(frameRef.table)`, a vestige of a former `string[]`. The list is a
revival, not an invention.

Constrain aliases to the existing `NODE_ID_PATTERN` (`/^[a-zA-Z_][a-zA-Z0-9_-]*$/`)
**plus dots**, since `system.parts` is a legal defaulted alias. This is not
cosmetic: `resolveSchemaAtPath` tests `isIndex(segment)` (`/^\d+$/`) **before**
falling through to `properties`/`additionalProperties`
(`resolve_schema_at_path.ts:124-132`), so a numeric-looking key would be misread as
an array index and silently kill editor completion at that path.

### 3.3 What this unlocks, and what changes

`mergeContributions` currently groups by physical table, so two paths reaching
`otel_logs` with different `where`s **throw `conflicting_where`** — you cannot have
two differently-filtered views of one table in a frame. Grouping by alias instead
makes that expressible (`otel_logs` and `errors` above). Same-alias conflicts still
throw, so nothing gets quieter.

`TableContribution` grows a `name` (alias) alongside `table` (physical); grouping
keys on `name`, and a group whose members disagree on `table` is a new
`conflicting_table` error.

### 3.4 The cross-table CSE collision — already guarded

An earlier concern was that `compile_common_expressions.ts` folded every table's
aggregate scalars into one flat CSE map with no collision guard, so two tables
defining the same aggregate scalar name would silently last-write-win — a latent
bug a reordering merge feature makes reachable.

**This turned out to be already handled** by #436's CSE-scoping refactor:
`keepReachableCseNodes` throws `ConflictingCommonExpressionError` on conflicting
same-name aggregates. Phase 0 verified this rather than adding a second guard —
the semantics match what we wanted (throw only on a genuine conflict; identical
definitions coexist). The row-level collisions that exist (`Table`, `PartName`,
`IsMutation` in `views/storage.frame.json`, `ErrorName` in `server.frame.json`)
stay in per-table projections and never reach the shared map.

### 3.5 Migration surface

Small and concentrated — a data migration more than a refactor.

- **5 TS sites** iterate `ViewTableDefinition[]`, all plain `for…of` with no index
  use: `compile_view.ts:74` (`collectFrameReferences`), `:100`
  (`collectContributions`), `:211` (`validateNoViewTableOverlap`),
  `frame_store.ts:1474` (`getViewFrameRefs`), `default_frame_definition.ts:12`.
  Everything downstream consumes `CompiledView.tables`, **already a `Map`**.
- **The compiler decoupling**: `ViewTableBinding` gains `table`;
  `compile_common_expressions.ts:248-273` reads `binding.table` for the `FROM`
  rather than the map key; `TableContribution` gains `name`. Small and localized,
  but it is the one behavioural change (alias-named CTEs) as opposed to a pure data
  reshape.
- **35 frame JSONs** (32 integration + 3 project), 68 table entries, 41 of them
  frame imports — plus **~300 block-level `from` props** that reference an aliased
  table, rewritten mechanically to the alias. Most already match (alias defaults to
  physical name); only distinct-alias frames actually change.
- **~7 doc snippets**, plus prose rewording (`views.md:54` "A view can list
  several tables"; `frame-schema.md:65,73`). Both copies of
  `noemata-overview/SKILL.md:23` must stay in sync; `opentelemetry.ts:25,58`
  carries the shape in prose strings.
- **~14 test/fixture files** with `ViewDefinition` literals.
  `compile_view.test.ts:33` already sorts keys.
- `packages/docs/schema/frame.json` is generated — regenerates via `pnpm all`.

Separately tracked: `use_search_suggestions.ts:61` takes
`view.tables.keys().next().value` — a de-facto primary table with no explicit
field. Being made explicit in its own change.

Update every consumer and shipped frame in place.

## 4. The merge algebra

### 4.1 Explicit override documents

One hand-authored tinyschema document per file type, mirroring the base
documents. These are narrow types, not partials — they reuse the base `$ref`s
(`page?: FramePage` points straight at `blocks.json#/$defs/Block`):

```ts
interface FrameDefinitionOverride {
  $schema?: string;
  title?: string;
  settings?: FrameSettings; // merge by key
  view?: ViewDefinitionOverride;
  templates?: TemplatesDefinitionOverride;
  page?: FramePage; // wholesale replace
  scope?: { where?: QueryWhereExpression; inherit?: boolean }; // `params` absent (D5)
}

interface ViewDefinitionOverride {
  imports?: Record<string, ViewImportOverride>;
  tables?: Record<string, ViewTableOverride>;
  where?: string;
  with?: Record<string, ViewScalar>;
}
```

An override can **add or replace** keys, not delete them. Deletion (a `null`
sentinel on map values) is deferred until a real use case needs it — adding it
later is a backward-compatible schema widening, whereas shipping it speculatively
means every merge and diff path has to reason about absence from day one. Until
then, `diffFrameDefinition` never needs to emit a deletion, so it simply doesn't
model one.

### 4.2 The rules

| Field                                       | Rule                                                                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`                                     | Replace.                                                                                                                                        |
| `settings`                                  | Merge by key. (Route-inherited render settings; the overlay layers onto whatever the chain resolved for the base.)                              |
| `view.imports`                              | Merge by key; entry field-wise.                                                                                                                 |
| `view.tables`                               | Merge by key; entry field-wise.                                                                                                                 |
| `view.tables[k].with`, `view.with`          | Merge by key; each scalar replaced wholesale.                                                                                                   |
| `view.tables[k].{table,where,timestamp}`    | Replace.                                                                                                                                        |
| `view.where`                                | Replace. (Not AND-combined — an override that wanted to narrow can restate the whole predicate; implicit conjunction is a rule nobody can see.) |
| `templates.blocks`, `templates.expressions` | Merge by key; each template replaced wholesale.                                                                                                 |
| `page`                                      | Replace wholesale.                                                                                                                              |
| `scope.where`, `scope.inherit`              | Replace.                                                                                                                                        |
| `scope.params`                              | Not expressible (D5).                                                                                                                           |

"Merge by key" adds new keys and replaces existing ones; there is no delete
(§4.1).

Two directions, one module, in `packages/frames/src/shared/` so both the app
(`FrameStore`) and the CLI (adopt) import it:

```ts
mergeFrameDefinition(base: FrameDefinition, override: FrameDefinitionOverride): FrameDefinition
diffFrameDefinition(base: FrameDefinition, edited: FrameDefinition): FrameDefinitionOverride
```

**Invariant, property-tested:** `merge(base, diff(base, edited)) ≡ edited` — for
every `edited` reachable through the override schema. Edits that aren't (a changed
`params`) make `diff` fail loudly rather than silently drop them
([§8.2](#82-adopt-is-partial-and-must-say-so)).

### 4.3 The consequence: seams are declared

Because `page` replaces wholesale, **the override granularity of a frame is
exactly the set of seams its author declared** — its named templates and its view
scalars. To change one stat you override the named template that contains it. If
that template is the whole tab body, you have taken over the whole tab body.

This is a real cost and it should be stated plainly rather than discovered: it
means the ergonomics of overriding an integration frame depend on how finely that
integration decomposes its page into named templates. `claude_code/index.frame.json`
today routes each tab through one `@block/use` →
`tabs/overview.templates.json#/block/body`, so the finest available seam is "the
entire overview tab".

That makes **decomposing shipped packs into named templates a follow-on
workstream**, and it is the deliberate trade: seams are chosen by the integration
author, not inferred by a merge algorithm walking a tree it doesn't understand.
An author can add a seam; nobody can accidentally depend on a node identity that
was never promised.

A future id-addressed page override (matching blocks by declared `id`) remains
open if declared seams prove too coarse in practice — but it is a second grammar,
and we should find out we need it before building it.

## 5. The overrides schema

The requirement: override files stay **JSON-Schema validated and autocompleted**,
on disk and in the in-app Monaco editor. Hand-authoring the override documents
(D1) makes this ordinary work rather than a schema-transform project.

### 5.1 What hand-authoring buys

Writing `frameDefinitionOverrideSchema` as a normal `ts.exact<FrameDefinitionOverride>()(…)`
avoids every hazard a derived deep-partial would have hit:

- **No `ts.exact` wall.** `ExactFactory` (`helpers.ts:169`) demands _invariant_
  `Equal<T, S['_T']>`. `DeepPartial<FrameDefinition>` will not distribute over the
  ~50-branch `Block` tagged union the way a derived schema would, so a builder-level
  partial could never typecheck. A hand-written interface just… matches.
- **No `oneOf` → `anyOf` rewrite.** Dropping `required` across the schema would
  destroy `oneOf` exclusivity (`{}` starts matching every branch of
  `TemplateDefinitionBlock`). We never drop `required` — `page?: FramePage` refs
  the real `Block` schema, which keeps its own `required` intact.
- **No null-wrapping.** Overrides add or replace, never delete (§4.1), so no
  property needs a nullable union.
- **No `$ref`/cycle handling.** We reference existing definitions
  rather than rewriting them.

The cost is that adding a field to `FrameDefinition` does not automatically make
it overridable. That is D2 working as intended: the new field gets a deliberate
decision, not an inherited one.

### 5.2 Wiring

- **New documents** must be added to `SCHEMA_DOCUMENTS` in
  `packages/frames-schema/src/schema_document_set.ts` — `serializeSchemaDocuments`
  enforces a closure guard: a cross-referenced document that isn't in the set
  leaves dangling `$ref`s. `pnpm gen:schema` regenerates the committed copies
  under `packages/docs/schema/`; `--check` runs in `pnpm all`.
- **On disk:** nothing further. `writeProjectSchemas` (`write_schemas.ts`) writes
  the same set to `.data/schemas/`, each document at its own `$id` — gitignored,
  regenerated each `up`, locked to the installed CLI version. Add a suffix branch
  to `install_frame_packs.ts:109-115` only if the new file type needs its
  `$schema` stamped. Editors resolve the relative `$schema`, and the relative
  cross-document `$ref`s between the files, themselves — verified against VS
  Code's bundled language server, with no fetch attempted.
- **In-app Monaco:** one branch in `schemaForPath` (`schema_for_path.ts:27`) plus
  one memoized schema. **Critical:** the file must go through
  `editor.tsx:476-491`'s `refUri` aliasing — registering the schema under the id
  the document's own `$schema` resolves to. Skip it and Monaco tries to fetch the
  project-relative path, fails, and **silently disables validation _and_
  completion**. That failure mode is already documented in the code comment there.
- **Init order:** any schema module importing the block/expression unions adds an
  edge to the repo's most cycle-sensitive graph — commit `3bf86ff5` ("break the
  block↔expression schema init-order cycle") exists because a swallowed
  `ReferenceError: Cannot access 'X' before initialization` silently rendered empty
  Storybook pages. Follow the established pattern (lazy/late-bound providers) and
  register the new unions in `schema_init_order.test.ts`.

### 5.3 Validation happens twice

- **The override file against the override schema** — good pointers, catches typos,
  drives editor diagnostics. A `validate_frame_overrides.ts` mirroring
  `validate_frame_definition.ts` is a near-copy (module-level `cachedValidator` +
  `createValidatorFromSchema`, errors through `coalesceSchemaErrors`; the validator
  is `@cfworker/json-schema`, not ajv). `validatePageDefinition` is the existing
  sibling precedent.
- **The merged result against the real `frameDefinitionSchema`** — a valid override
  can still merge into an invalid frame (e.g. a `with` scalar referencing a table
  the override renamed). `validateAll` already validates the loaded
  `document.definition`, so if merging happens at load in `FrameStore`, this check
  is free.

## 6. Phase 1 — `.local` overlays

> **Landed.** The override representation (`FrameDefinitionOverride` /
> `PageDefinitionOverride` / `TemplatesFileDefinitionOverride` +
> `ViewDefinitionOverride`, in `override/frame_definition_override.ts`), the
> merge algebra (`override/merge_frame_definition.ts`), the override schemas
> (validated + autocompleted, generated as `frame.overrides.json` /
> `page.overrides.json` / `templates.overrides.json` and written to
> `.data/schemas/`), and the FrameStore `.local` overlay wiring below all
> shipped together. `.overrides` (Phase 2) reuses the same representation, merge,
> and schemas — only the lifecycle differs. `diffFrameDefinition` (§4.2) and key
> deletion remain deferred to their own phases.
>
> **Provenance, not a flattened re-serialize.** The merge produces a
> `MergedDocument` (`document/merged_document.ts`) that holds the
> identity-preserving merged object and its parsed source files (`sources`), and
> answers every source lookup from those files: by fragment identity for
> `getPointer`, and from the last overlay to the base for pointer lookups. The
> engine's `resolveSourceDocuments` reads the files from
> `SourceLocatableDocument.sourceDocuments`, so an overlaid fragment's error
> snippet and inspect "Open in editor" resolve to the overlay or base file that
> authored it. This is the foundation the Phase 3 "Customize this block" surface
> (§8.3) builds on. There is no `JSON.stringify` round-trip: the refs, the
> fragments and the definition nodes are built from the merged object. A merged
> document reports a materialization issue of a source file for as long as the
> merged value holds the value the issue names.

### 6.1 Naming, verified

| Base                      | Overlay                         |
| ------------------------- | ------------------------------- |
| `index.frame.json`        | `index.frame.local.json`        |
| `index.page.json`         | `index.page.local.json`         |
| `overview.templates.json` | `overview.templates.local.json` |

Checked against the real matchers (`createPathMatcher` over `FRAME_FILE_PATTERNS`,
and `isLocalPath`):

| Path                         | frame glob | isLocal  |
| ---------------------------- | ---------- | -------- |
| `index.frame.json`           | true       | false    |
| `index.frame.local.json`     | **false**  | **true** |
| `index.frame.overrides.json` | **false**  | false    |
| `index.local.frame.json`     | **true**   | true     |

So `.local` last, before the extension, is load-bearing in both directions: the
overlay is invisible to frame-tree enumeration (never becomes a route) **and**
inherits VCS exclusion, gitignoring, and non-revertability with zero new code.
Put `.local` in the middle (`index.local.frame.json`) and it gets wrongly
enumerated as a frame — the last row is the trap.

Markdown overlays are out of scope: no structural merge for prose.

### 6.2 Wiring

- **Read**: `fetchDocument` / `fetchPageDocument` / `fetchTemplatesDocument`
  (`frame_store.ts:1348`, `:1405`, `:965`) read base + overlays via
  `workspace.bulk()` for the known path set — not sequential reads.
- **Enumerate**: add overlay globs to the watched set so an overlay edit emits a
  `FileChange`, while keeping them out of frame-tree enumeration.
- **HMR**: overlay paths must be recorded via `recordRouteDependencies`
  (`frame_store.ts:413`), or `dependenciesChanged` won't fire, `getRouteRevision`
  won't bump, and the edit renders nothing.
- **Dependency graph**: `resolveAffectedTargets` must map an overlay edit to its
  base frame, or `noemata validate --hook` silently passes on a broken override.
- **Missing base**: an overlay with no base is a validation error, not a silent
  no-op.

## 7. Phase 2 — `*.overrides.*` overlays

> **Landed.** The single-overlay machinery from Phase 1 was generalized to an
> ordered two-layer chain. `frame_overlay_paths.ts` now models a base's overlays
> as an ordered list — `overlayLayersFor(base)` returns `.overrides` then
> `.local` in apply order, each carrying a `versioned` flag; `FRAME_OVERLAY_PATTERNS`
> / `isOverlayPath` / `toBasePath` cover both suffixes. `readBaseWithOverlay`
> reads the base plus every present layer in one `bulk` (the no-overlay
> single-`read` fast path is unchanged), and the fetch\* callers fold them left to
> right through `applyOverlay` with the overlay record of the file kind, so each layer is
> validated against the override schema and merged in turn. Provenance stays exact
> across all three files: a merged document's `sourceDocuments()` lists the base and
> every applied overlay, so a fragment authored in the base, the
> `.overrides`, or the `.local` file resolves its snippet / inspect target to the
> right file. `update_gitignore.ts` ignores managed pack **contents** (`@frames/@*/**`)
> and re-includes the directories and `*overrides*` files, while `.local` stays
> ignored. The editor maps `*.overrides.json` to the same override schemas as
> `.local`.

Same merge, same schema; the differences are lifecycle, not mechanism.

- `index.frame.overrides.json` — **versioned**: committed, shared, reviewed like
  any other frame file. Also invisible to `*.frame.json` globbing (§6.1).
- The generated pack `.gitignore` ignores the pack's **base** files and tracks
  `*.overrides.*` siblings in the same directory.
- Merge order (D3): base ⊕ overrides ⊕ local.

The pack install only ever touches the base layer, so overlays carry every
customization. A full fork is a copy of the pack's files outside the pack
directory.

## 8. Phase 3 — adopt, and pulling upstream updates

### 8.1 Retain the shipped base

The single missing primitive. `.pack.json` stores `{ path, sha256 }`
(`pack_io.ts:22-25`) but is **rewritten on every install**, so the hash always
describes what Noemata just wrote — never a retained merge base. Today the system
cannot distinguish "user edited" from "upstream changed".

Cache the **previously installed bytes**, mirroring the pack under `.data/`
(gitignored, alongside the generated schemas). Not the current integration source:
after a CLI upgrade, source is `shipped_new`, and adopt needs `shipped_old` — the
bytes the user actually edited against.

The pack install then becomes a state machine, per pack file:

| Condition                                                        | Action                                                                                                                 |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `hash(on_disk) == hash(shipped_old)`                             | Clean. Write `shipped_new`. (Today's byte-compare fast path, preserved.)                                               |
| `hash(on_disk) != hash(shipped_old)`                             | **Diverged → adopt.** `diffFrameDefinition(shipped_old, on_disk)` → write as override → restore base to `shipped_new`. |
| Override touches key `K`, and `shipped_old[K] != shipped_new[K]` | **Upstream/override conflict.** Warn, naming the key. Don't guess.                                                     |

That last row is the prize: real three-way conflict detection ("upstream changed
`TtftP95`, which your override also modifies") instead of silent
last-writer-wins. It also upgrades a reinstall over edited pack files from
force-overwrite to a genuine 3-way merge.

The pack install never prompts per file — `integration reinstall`,
`integration watch` and `--yes` all run unattended — so adoption needs an explicit flag (`--adopt-edits`) plus an
interactive prompt when a TTY is present.
Declining degenerates to today's behaviour — overwrite — but _loudly_.

### 8.2 Adopt is partial, and must say so

Explicit rules (D2) mean `diff` can only emit what the override schema expresses.
Two cases need honest reporting rather than a silent best effort:

- **An edit outside the override surface** (`scope.params`, per D5) cannot be adopted at
  all. Say so and leave the file alone; don't adopt half of it.
- **An edit anywhere inside `page`** adopts as a _wholesale page override_ (D4).
  That is a real consequence — upstream page changes will no longer reach this
  frame — and adopt must tell the user, not quietly hand them a frozen page. It is
  also the strongest argument for finer declared seams (§4.3): the better the pack
  decomposes, the smaller the thing adopt has to freeze.

### 8.3 Surfaces

- `noemata integration diff` — what diverged, what conflicts.
- Editor panel: "this file is managed — save your change as an override?", reusing
  `EditorStore`'s existing conflict vocabulary.
- Inspect mode: "Customize this block" → opens/creates the override at the nearest
  declared seam, reusing the block→source-pointer machinery
  (`use_inspect_open_in_editor.ts`).

## 9. Sequencing and risk

| Phase | Ships                                                                 | Risk                                                                                                                                                    |
| ----- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 ✅  | `tables`/`imports` split, alias-keyed, alias-named CTEs (landed #440) | Done. CSE guard already existed (#436). ~35 JSONs + 5 TS sites + mechanical block-`from` renames; one behavioural change (alias-named CTEs).            |
| 1 ✅  | Override documents + merge module + `.local` overlays                 | Done. Merge at the FrameStore parse boundary; overlay hashes tracked in a `FrameTree.overlays` map (HMR) and mapped overlay→base for the validate hook. |
| 2 ✅  | `*.overrides.*` + gitignore narrowing                                 | Done. Generalized Phase 1's single overlay to an ordered base ⊕ overrides ⊕ local chain; recursive `sourceDocuments()` flatten keeps 3-file provenance. |
| 3     | Base cache + adopt + conflict detection + surfaces                    | Medium. The state machine is the subtle part; the cache is trivial.                                                                                     |
| 4     | Decompose shipped packs into finer named templates                    | Low per pack, but it is what makes §4.3 pay off. Can proceed incrementally, pack by pack.                                                               |

Phase 0 stands alone regardless of whether the rest lands. Phase 3's base cache is
independently valuable: even with no merge feature at all, "your edit to a managed
file will be overwritten" beats silence.

**Deferred, tracked:** key deletion via a `null` sentinel (§4.1); id-addressed
page overrides (§4.3); markdown overlays; explicit primary-table selection (in
flight separately).
