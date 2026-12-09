import type { BlockPanelInput } from '@noemata/frames-schema/blocks/nodes/blocks/panel/panel_schema.ts';
import { useDeclaredId } from '../../../runtime/hooks/use_declared_id.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { elementResult, type Reducer, type ReducerResult } from '../../../runtime/reducer.ts';
import { inspectable } from '../inspectable/inspectable.ts';
import { buildPanelElement, panelBoundary, useResolvedPanelProps } from './build_panel.ts';

/**
 * Reducer for `@block/panel` — the body block from `useWithBlock`, wrapped in
 * the same `@element/panel` every viz block builds, from the same resolved
 * {@link useResolvedPanelProps}.
 *
 * The panel wraps itself in `@element/inspectable` so it is the inspect
 * boundary surfaced by inspect mode — the block registers itself here rather
 * than requiring frame authors to opt in. The body and the panel props both
 * resolve inside that boundary's own node, so what runs here reads props and
 * cannot fail: a panel whose content or title fails to resolve is still
 * inspectable, and still owns its queries.
 */
const panelReducer: Reducer<BlockPanelInput> = {
  reduce(props: BlockPanelInput): ReducerResult {
    useDeclaredId(props.id);
    return elementResult(
      inspectable(() => {
        const body = useWithBlock(props);
        return elementResult(buildPanelElement(useResolvedPanelProps(props), body!));
      }, panelBoundary(props)),
    );
  },
};

export default panelReducer;
