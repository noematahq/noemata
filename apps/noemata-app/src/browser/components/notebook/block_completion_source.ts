import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { FrameResolver } from '@noemata/frames/shared/db/frame_resolver.ts';
import { nearestQueryTable } from '@noemata/frames/shared/db/query_text_completion.ts';
import { queryTextKindAtPath } from '@noemata/frames/shared/db/query_text_kind.ts';
import type { EditorCompletionSource } from '../../editor/completion.ts';

/**
 * The lookups of a view for one completion. The completion source disposes
 * the value once the completion has settled, which releases the lease that
 * keeps the view instance of the lookups undisposed.
 */
export interface LeasedViewMetadata extends Disposable {
  readonly metadata: DBViewMetadata;
}

/**
 * The lookups of the view of the frame `frame` with the lease on the runtime
 * that `resolver` resolves for it. The lookups compile against the view
 * instance of that runtime, so the holder disposes the result after the last
 * lookup has settled.
 */
export async function leasedFrameMetadata(
  resolver: Pick<FrameResolver, 'resolve'>,
  frame: string,
): Promise<LeasedViewMetadata> {
  const lease = await resolver.resolve(frame);
  try {
    return {
      metadata: lease.runtime.engine.metadata(lease.runtime.frame.view),
      [Symbol.dispose]: () => lease[Symbol.dispose](),
    };
  } catch (error) {
    lease[Symbol.dispose]();
    throw error;
  }
}

/**
 * An autocomplete, or a thunk that resolves one for a completion. The thunk
 * is invoked lazily, once the cursor is on a query-text field, and once per
 * request, so a frame-scoped cell resolves its frame's view when a completion
 * needs it and holds the view for that completion.
 */
export type BlockAutocompleteResolver = DBViewMetadata | (() => Promise<LeasedViewMetadata>);

/**
 * Build an {@link EditorCompletionSource} for a notebook block cell: detect the
 * query-text role of the string under the cursor (against the `@block/*` schema)
 * and, when it is one, complete it through the shared embedding pipeline. The
 * column/value scope is the cell's own nearest enclosing `from` (derived
 * per-request from the edited value), so each cell completes against the table
 * its own `from` names. Returns `null` for non-query positions, so plain string
 * fields fall back to Monaco's JSON completions.
 *
 * `autocomplete` supplies the engine that DESCRIBEs whatever table the cell's
 * `from` resolves to — a frame-less one (empty view) for self-contained cells,
 * or a frame-scoped one (so view scalars/CSEs surface) for cells bound to a
 * frame, passed as a thunk so the frame's view is resolved lazily.
 * `contextKeys` are in-scope names offered when completing a `from` itself.
 */
export function createBlockCompletionSource(
  autocomplete: BlockAutocompleteResolver,
  options: { contextKeys?: readonly string[] } = {},
): EditorCompletionSource {
  return async ({ path, value, text, cursor, signal }) => {
    const kind = queryTextKindAtPath(blockSchema, path, value);
    if (kind === undefined) {
      return null;
    }
    // The lookups compile against their view instance, so the lease stays open until they settle.
    using leased =
      typeof autocomplete === 'function'
        ? await autocomplete()
        : { metadata: autocomplete, [Symbol.dispose]: () => {} };
    // The `from` being edited is the table position itself — it has no
    // enclosing scope of its own.
    const table = kind === 'table' ? undefined : nearestQueryTable(value, path);
    const result = await leased.metadata.complete({
      kind,
      input: text,
      cursor,
      tables: table ? [table] : undefined,
      contextKeys: options.contextKeys,
      signal,
    });
    return { items: result.suggestions, range: result.range };
  };
}
