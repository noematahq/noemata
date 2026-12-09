---
name: frame-content-jumps
description: Diagnose and fix content jumps / layout shift while a Noemata frame loads (panels appearing late and pushing siblings, slots collapsing then expanding). Use when investigating "the page jumps as it loads", flicker, or reserving space for not-yet-rendered frame content. Covers the engine→React render pipeline, the Playwright/CDP probing harness, and the reservation + preload fix patterns.
---

# Diagnose frame content jumps

A "content jump" is layout shift during frame load. A panel can resolve late
and push everything below it down, or a slot can render collapsed (0px) and
then expand. Use this guide to identify the cause and choose a fix.

**Measure the committed DOM over time.** The engine builds many snapshots per
load, but React commits only some of them. Layout shifts occur in the committed
DOM.

## Render pipeline

```
reducers (per @block) → engine builds a Snapshot per render cycle
  → engine.renderComplete$ fires  → useEngineSnapshot setSnapshot(buildSnapshot())
  → React reconciles + commits     → ComponentElementSlot renders each SnapshotNode
```

Facts for diagnosis:

- **`renderComplete$` fires ~10–20× per load** (bursts at mount, then per query
  resolution), settling mid-stream. `snapshot.settled` /
  `engine.waitUntilSettled()` mean _all data is stable_. The renderer measures
  after its render stream becomes stable, when the committed DOM is final.
- **React coalesces the rapid stream.** Under load it runs the intermediate
  (loading) renders but **commits only the latest/settled one** — so suspended
  _loading panels often never paint_. Side effects in those renders can still
  occur. Do not mutate during render and rely on that render painting.
- **A `SnapshotNode` has a stable `id`** — the engine node id is a structural
  path (`${parent.id}/${segment}`, see `node_instance_manager.ts`), identical
  across reloads when the structure is unchanged. Use this ID as the persistence
  key.
- **`component_element_slot.tsx` splits pending by whether there is stale
  content.** `node.suspended` (reducer threw `BlockSuspendSignal` — chunk loading
  or `useAsyncValue` not emitted) with `props !== null` is a _refetch_: the stale
  render is kept and handed to `StaleFrame`. With `props === null` it is a _first
  load_ → `BlockSkeleton`. The snapshot builder can still drop a pending child to
  `null`, so a parent can render with empty children.
- **Mounting a revalidation scrim is a layout event, not a paint.** `StaleFrame`
  stays mounted around resolved content (`display: contents` while current) so a
  stale transition never remounts the subtree; entering a scrimmed state swaps it
  to a real box, and that box must hand the slot straight back to its child.
  `inspectableWrapperStyle` (a flex column) is the one contract: it keeps a
  filling child filling — `height: 'fill'` lowers to `flex: 1` (`dimension.ts`),
  which a non-flex box makes inert — without stretching a content-sized child or
  reflowing content that returns several roots. **Do not reach for a grid here**:
  `grid-template-rows: minmax(0, 1fr)` stretches the first child unconditionally,
  which inflates a content-sized block under `align_items: 'start'`, stretches
  the first of several roots, and blows a notebook cell's block to the viewport
  height. `useRevalidationDelay` gates the box and scrim together. A refetch
  that resolves inside the delay then makes no DOM changes.
- **Compare each candidate wrapper with the `display: contents` baseline.**
  Build the parent/child shapes in a bare Chromium page, measure
  the child under each candidate style, and diff against no-wrapper. Cover at
  least: filling child (`flex: 1`) in a flex column and in a fixed grid cell;
  content-sized child under `align_items: 'start'`, in a fixed grid cell, and in
  an auto-height block parent (a notebook cell); multi-root content; a child
  filling via `height: 100%`. Give content-sized children `height: auto` with a
  fixed-height inner box — an explicit height on the child disables
  `align-self: stretch` and every candidate passes for the wrong reason.
- **A container commits even when its data-bound children render nothing.** The
  `@element/grid` div is in the DOM (just 0px) while its stats are absent. This
  makes container-level reservation possible — see fixes.

## The probing harness

Drive a real Chromium with CDP CPU-throttling (the transient is sub-frame at
real speed) and sample the committed DOM over the load. Reuse the
`playwright-core` pulled in transitively by the `@playwright/mcp` devDependency
(pnpm keeps it un-hoisted, so resolve it via the Playwright MCP package rather
than a bare `playwright-core` import).

**Warm up the frame, then measure its second load.** This separates data
loading from cold code-split chunk loading. Reload the frame URL directly
between loads. Visiting `/` changes the app layout and can put the frame in a
different reservation width bucket, where the saved heights do not apply.

```js
// boilerplate: warm chunks and reservations, then measure a throttled reload
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(8000);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU }); // measure this load
await page.goto(URL, { waitUntil: 'domcontentloaded' });
```

**Start with the Layout Instability API.** Install a `PerformanceObserver` on
`layout-shift` with `addInitScript` to identify each shifted node and its
previous and current rect. Include `x` and `width`: a card can shift sideways
when earlier grid siblings render, even if its top stays fixed. Ignore the
~0.027 shift around 900 ms from the app shell's splitter spinner.

**DOM-position timeline.** Poll every ~80–100ms; track the
`top` of a few text landmarks (the panel that jumps, the thing above it) and the
heights of `[data-reserve-id]` wrappers. Dedup consecutive identical samples:

```js
const byText = (n) => {
  const el = [...document.querySelectorAll('*')].find(
    (e) => e.children.length === 0 && e.textContent?.trim().startsWith(n),
  );
  return el ? Math.round(el.getBoundingClientRect().top) : null;
};
// → log t, byText('Adoption'), byText('Total cost'), reserve heights, loading count
```

**Refetch, not just load.** Stale-state bugs never show on a cold load. Drive the
timerange picker (`[role="combobox"][aria-label="Time range"]`, then
`getByRole('option', { name: 'Last 7 days', exact: true })` — labels in
`timerange_quick_ranges.ts`) and sample across the refetch. Install the sampler
**in-page on `requestAnimationFrame`** rather than polling from Node: it catches
sub-frame transients a 50 ms poll walks straight past. Track per
`.chakra-card__root` its height, `.chakra-card__body` height and largest `svg`;
`hMin !== hMax` for any card is the bug. Count
`[data-testid="block-loading-overlay"]` **globally, not inside the card** — the
scrim is a sibling of the card inside `StaleFrame`, so a card-scoped query always
returns zero. A card that refetches with no scrim anywhere above it means a
suspension was dropped.

**Run a throttle sweep.** Set `CPU_THROTTLE` to 1, 2, 4, and 6.
Heavy throttle exaggerates React's coalescing (loading states stop committing);
real speed shows what users see. A fix that only works at light throttle hasn't
addressed the committed-state problem.

**Engine/snapshot instrumentation** when the DOM and your model disagree: drop a
temporary `console.log` in `SnapshotBuilder.buildNode` (dump the node's engine
`childIds.size` and each child's `state.suspended` / `output.element`), or in the
`useEngineSnapshot` subscription (count `settled` plus suspended nodes per
emission). Capture it with `page.on('console', …)`. **Revert all instrumentation
before committing** (it trips `no-console` lint). This is how you tell "engine
built it suspended" from "React never committed it" from "snapshot dropped it to
null".

**Frame-accurate capture** for a visual record: `Page.startScreencast`
(jpeg frames over CDP, no ffmpeg needed) → write each `screencastFrame` to a
file → `Read` them; or `ffmpeg -i video.webm frame_%04d.png` and read the stills
around the transient.

## Common causes (check in this order)

1. **An unresolved component module suspends its slot, hiding the subtree and
   its skeleton.** `registry.getAsync` returns a pending promise for a type that
   has not been preloaded, even when its chunk is cached. React can wait up to
   300 ms before showing the boundary again. Affected slots remain empty
   `display: contents` frames even though the snapshot already contains their
   nodes, then appear complete. Types that share a module belong in one
   `Registry.registerGroup`: loading any member fulfills all of them, and
   `preloadFrameModules` loads every group. The core blocks and components are
   one group each. Add lazy types emitted by a reducer to `PRELOAD_OVERRIDES`:
   `@block/page` emits `@block/crosshair`,
   `@block/tabs` emits `@block/outlet`, and `@block/query_bar` emits
   `@block/timerange` and `@block/filter_bar`. To find an unresolved type, log
   `(promise).status` before `use()` in `ComponentElementSlotInner`.
2. **Progressive data resolution** — each panel renders when _its_ query lands,
   so a top panel whose query is slow appears after the ones below it and shoves
   them. The container collapses to 0px while its query is pending.
3. **Measure-after-paint** — a component reads its size in `useEffect` (post-paint)
   and renders 0×0 first. Fix: `useLayoutEffect` (see `use_dimensions.ts`).
4. **A wrapper a state change introduces severs the child's fill chain** — the
   shift lands on a _refetch_, not a load, and the parent slot keeps its size
   while the content inside shrinks. Walk the ancestor ladder: the tell is a box
   where `display: contents` used to be.

## Fix patterns

- **Size a viz panel's first-load skeleton from its previous height.** Viz
  blocks render their panels inside an `@element/inspectable` boundary. The
  boundary records its settled height with `data-reserve-self` and passes that
  height to its direct child's skeleton on the next load. Resolved content does
  not receive the height, so panels that fill their slots keep their layout.
  Before any height is recorded, the skeleton takes the panel's authored row
  height (`height: '53r'`, via `panelBoundary`), or its intrinsic size when the
  panel has none. A content-sized panel that jumps on a first visit, such as a
  rail timeline, can author `height` to hold its size.

- **Reserve at the container, not the leaf.** Leaves are coalesced away; the
  container stays committed (empty). Hold a measured `min-height` on it
  (`RESERVABLE_CONTAINERS` in `component_element_slot.tsx`). Persist the height
  keyed by `SnapshotNode.id`, width-bucketed, one entry per frame
  (`use_reservations.ts`); measure after the render stream becomes stable and
  when the width bucket changes. Measure the wrapper's _content child_ so the
  reserved `min-height` doesn't inflate the reading. First visit learns;
  reloads hold.
- **Preload emitted code-split modules.** `PRELOAD_OVERRIDES` in
  `packages/frames/src/shared/blocks/registry/preload_frame_modules.ts` resolves
  recursively. An `@block/...` entry preloads its reducer and the reducers and
  components it emits; an `@element/...` entry preloads a component. The app
  waits for modules to load before showing the frame, while queries load
  concurrently.
- **Move a trivial emitted reducer to core** (`core_block_reducers.ts`) when it's
  pure and ubiquitous (e.g. `@block/stack`) — never worth its own chunk.
- **`useLayoutEffect`** for any measure-then-render-from-size component so the
  size is known before first paint.

## Gotchas that cost time

- Don't trust `childMarkers`/prefix-matching on node ids; the rendered type can
  differ from the suspended type (a `@block/stat` renders as `@element/layers`).
  Key persistence by `id`; decide reservability where the type is known.
- The dev renderer's registries live in `components/elements/frame_registries.ts`
  (module singletons) — preloading those exact instances is what makes warming
  work.
- `waitUntilSettled` resolving ≠ everything painted: React may still be committing
  the (now stable) tree for tens of ms after.
- A 1–2px residual usually traces to an _unreserved element above the content_
  (e.g. the query bar swapping a `Loading…` for its real control) — fix the
  upstream chunk/height, not the reserved container.
- If a header row grows when a control appears, compare its height with
  `CONTROL_HEIGHT`. The filter bar's hard-coded `minH` was 36 px after the
  controls shrank to 28 px. Size control rows from `CONTROL_HEIGHT`.
