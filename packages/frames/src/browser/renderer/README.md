# Renderer

React rendering infrastructure for the block runtime engine.

## Packages

The renderer is split across two packages:

### `@noemata/frames` (this package)

Framework-agnostic plumbing with no ChakraUI dependency:

- **`component_render_context.tsx`** — React context providing `Registry<AnyComponent>`
- **`use_component_render_context.ts`** — Hook to consume the render context
- **`use_engine_snapshot.ts`** — Hook subscribing to `engine.renderComplete$`

### `@noemata/noemata-app` (`elements/renderer/`)

ChakraUI-dependent rendering components:

- **`runtime_renderer.tsx`** — Top-level `RuntimeRenderer` component
- **`component_element_slot.tsx`** — Recursive element renderer with children pre-rendering
- **`slot_error_boundary.tsx`** — Per-slot React error boundary
- **`slot_error_display.tsx`** — Inline error display using Chakra semantic tokens
- **`slot_loading_indicator.tsx`** — Loading state for engine-level suspension

## `useEngineSnapshot`

Hook that subscribes to `engine.renderComplete$` and returns the latest `Snapshot`.
Snapshots use structural sharing — unchanged subtrees keep referential identity.

Pass the root frame ID, or `null` for an unframed renderer. Render
spans include that ID as `noemata.frame_id`, together with the render session
and index. The duration metric has no frame-ID dimension.

## Children as slots

Components receive pre-rendered children:

```tsx
// Array children (e.g. stack)
<Stack>{props.children}</Stack>

// Named slots (e.g. panel)
<Header>{props.children.header}</Header>
<Body>{props.children.body}</Body>
```
