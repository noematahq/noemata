import type { Height, Width } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementSidebar } from '@noemata/frames/shared/blocks/nodes/blocks/sidebar/sidebar_element.ts';
import type { BlockSidebarInput } from '@noemata/frames-schema/blocks/nodes/blocks/sidebar/sidebar_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';

/** Default reopen glyph when the author doesn't override `icon`. */
const DEFAULT_COLLAPSED_ICON = 'square-arrow-right';

/**
 * Reducer for `@block/sidebar`.
 *
 * - Extracts the body child via `useWithBlock`.
 * - Binds the open/closed state via `useBindableState`: an omitted `open`
 *   defaults to a writable in-memory `@expr/state` seeded `false` (collapsed);
 *   a read-only binding drops the setter so the component hides the toggle.
 * - Resolves the optional title and the collapsed-state icon (default
 *   `square-arrow-right`), plus the box `padding` (default `md`).
 * - Always emits the body so it stays mounted across collapse — the component
 *   hides it with CSS, preserving any interactive state inside.
 */
export default createBlockToElementReducer<BlockSidebarInput, ElementSidebar>((props) => {
  const body = useWithBlock(props);
  const [open, setOpen] = useBindableState<boolean>(props.open, false);

  const [title, icon, padding, width, height] = useAsyncValue([
    useExpressionValue<string>(props.title),
    useExpressionValue<string>(props.icon),
    useExpressionValue(props.padding),
    useExpressionValue<Width>(props.width),
    useExpressionValue<Height>(props.height),
  ]);

  return {
    '@element/sidebar': {
      ...(typeof title === 'string' && title.length > 0 && { title }),
      open,
      ...(setOpen && { setOpen }),
      icon: icon || DEFAULT_COLLAPSED_ICON,
      padding: padding ?? 'md',
      ...(width !== undefined && { width }),
      ...(height !== undefined && { height }),
      children: body,
    },
  };
});
