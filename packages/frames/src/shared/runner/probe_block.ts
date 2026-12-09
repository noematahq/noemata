import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { useAsyncValue } from '../blocks/runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../blocks/runtime/hooks/use_expression_value.ts';
import { elementResult, type Reducer } from '../blocks/runtime/reducer.ts';
import type { Snapshot, SnapshotNode } from '../blocks/runtime/snapshot.ts';

/**
 * A minimal block that evaluates one expression and exposes its resolved value
 * verbatim in element props — the headless runner's value reader. Never
 * authorable (absent from the `Block` union and every schema); hosts register
 * it explicitly: the test harnesses (via {@link PROBE_BLOCKS}), and CLI
 * expression execution when it lands. It reads the exact output of any
 * expression (`@expr/query` → `Table`, `@expr/handlebars` → string, …)
 * without depending on how a display block would format it.
 *
 * TODO: adopt this probe more widely across the frames unit tests (the
 * per-expression `*_compiler.test.ts` and block reducer tests), which today
 * hand-roll bespoke reader blocks / manual Observable plumbing to read a
 * compiled value.
 */
const PROBE_BLOCK_TYPE = '@block/probe';
export const PROBE_ELEMENT_TYPE = '@element/probe';

interface ProbeProps {
  value: Expressible<unknown>;
}

export const probeReducer: Reducer<ProbeProps> = {
  reduce(props) {
    const value = useAsyncValue(useExpressionValue(props.value));
    return elementResult({ [PROBE_ELEMENT_TYPE]: { value } });
  },
};

/** Build a `@block/probe` block wrapping the given expression. */
export function probe(value: Expressible<unknown>): AbstractBlock {
  return { [PROBE_BLOCK_TYPE]: { value } };
}

/** The standard `extraBlocks` map registering the probe block. */
export const PROBE_BLOCKS: Record<string, Reducer> = { [PROBE_BLOCK_TYPE]: probeReducer };

/**
 * Read the resolved value surfaced by the single probe in a snapshot. The
 * value is returned raw (not snapshot-serialized), so `Table` results survive
 * intact for the caller.
 */
export function readProbeValue<T = unknown>(snapshot: Snapshot): T {
  const nodes = findProbeNodes(snapshot);
  if (nodes.length !== 1) {
    throw new Error(`Expected exactly one "${PROBE_ELEMENT_TYPE}" node, found ${nodes.length}`);
  }
  if (!nodes[0].props) {
    throw new Error('Probe element resolved to null props');
  }
  return nodes[0].props.value as T;
}

/**
 * Depth-first collect of every probe element node, walking `props.children`
 * whether it is a node, an array, or a keyed record — mirroring how the
 * snapshot builder nests children.
 */
function findProbeNodes(snapshot: Snapshot): SnapshotNode[] {
  const found: SnapshotNode[] = [];

  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    if (isSnapshotNode(value)) {
      if (value.type === PROBE_ELEMENT_TYPE) {
        found.push(value);
      }
      if (value.props && 'children' in value.props) {
        visit(value.props.children);
      }
      return;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
      visit(entry);
    }
  };

  visit(snapshot.root);
  return found;
}

function isSnapshotNode(value: object): value is SnapshotNode {
  return 'type' in value && typeof (value as { type: unknown }).type === 'string';
}
