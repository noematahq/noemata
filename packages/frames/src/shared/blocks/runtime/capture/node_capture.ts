import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Filter } from '../filter_context.ts';
import type { NodeSourceLocation } from '../node_source_location.ts';
import type { NodeCaptureTemplates } from './local_templates.ts';

/** The current value of a captured context read, when one replayed synchronously. */
export type NodeCaptureValue = { available: true; current: unknown } | { available: false };

/** One context key read somewhere inside a captured node's subtree. */
export interface NodeCaptureRead {
  key: string;
  /**
   * Where the key is declared relative to the captured fragment: `internal`
   * (declared by a context inside the subtree, so the fragment is
   * self-contained) or `external` (a crossing edge a standalone copy must
   * materialize). When readers inside the subtree resolve the same key both
   * ways (shadowing), `external` wins — the copy still needs the outer slot.
   */
  scope: 'internal' | 'external';
  /**
   * `binding` = writable (`BehaviorSubject`-backed) state; `computed` =
   * read-only; `unknown` when the key never resolved against a real context
   * chain (e.g. a `ScopeOverlay` loop local such as `$item`).
   */
  kind: 'binding' | 'computed' | 'unknown';
  /**
   * The declaring expression, carried as-is for an external `binding` or
   * `computed` read whose owner's authored `extend` entry could be recovered
   * (`@expr/state` for a writable binding, an arbitrary expression such as
   * `@expr/query` for a computed edge). The *authoring* copy re-declares it so
   * the copy stays live; the *notebook* copy ignores it and freezes a value
   * instead. The expression's own dependencies (per-entry ledger of the
   * declaring node) are chased into further reads, so the carried expression
   * resolves in the copy too. Absent when the declaration is unrecoverable
   * (e.g. a frame-param seed) — authoring then falls back to a value seed.
   */
  expression?: unknown;
  /**
   * The key's current value, peeked at capture time. Present on any
   * `external` read the notebook copy freezes and on authoring's value-seed
   * fallback: bindings always carry it (cheap, `BehaviorSubject`-backed) and a
   * read the captured subtree *directly* reads carries it too (its value is
   * already live, so the peek replays for free). Absent only on a **cold**
   * computed source — one reached solely as a carried expression's dependency,
   * never read by the subtree — where a peek would start (then abort) its
   * underlying work for nothing; that read travels by its carried expression.
   * Internal reads carry neither value nor expression.
   */
  value?: NodeCaptureValue;
}

export interface NodeCaptureFrame {
  /**
   * The frame id (e.g. `services/checkout`), as `FrameRuntime.getFrameId()`
   * produces it. It is already segment-encoded, so it travels as a
   * `{ frame_id }` reference rather than a route.
   */
  frameId: string;
}

/**
 * Everything `Engine.captureNode` can determine about a rendered node: its
 * authored fragment plus the context it depends on, derived from the
 * per-node {@link ContextReadLedger}s of the subtree. The input to
 * `buildStandaloneBlock`.
 */
export interface NodeCapture {
  nodeId: string;
  /** Authored source of the fragment, when resolvable. */
  source?: NodeSourceLocation;
  /** Deep clone of the authored JSON subtree that produced the node. */
  fragment: unknown;
  /**
   * String-keyed context reads aggregated over the subtree, sorted by key.
   * Reserved engine keys (`_frameRuntime`, `_templateRegistry`, `_rootFrame`,
   * `_filter`, `_timerange`) are excluded — they surface via the dedicated
   * fields, or the copy re-establishes them itself.
   */
  reads: NodeCaptureRead[];
  /** Set when the subtree reads the ambient frame runtime from outside the fragment. */
  frame?: NodeCaptureFrame;
  /** Current ambient `_timerange` value, when the subtree reads it from outside the fragment. */
  timerange?: Timerange;
  /**
   * Every filter in the ambient filter scope, disabled ones included, when the
   * subtree reads that scope from outside the fragment.
   */
  filters?: Filter[];
  /** Private helper definitions referenced by the fragment or carried expressions, transitively. */
  localTemplates: NodeCaptureTemplates;
}
