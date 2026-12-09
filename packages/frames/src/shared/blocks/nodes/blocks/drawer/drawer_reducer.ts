import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementDrawer } from '@noemata/frames/shared/blocks/nodes/blocks/drawer/drawer_element.ts';
import type { BlockDrawer } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import type { ResolvedTextInput } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { textBlockWithDefaults, type TextDefaults } from '../text/text_defaults.ts';
import { BlockDrawerSubjectError } from './drawer_errors.ts';

const TITLE_STYLE: TextDefaults = { size: 'lg', weight: 'semibold' };
const DESCRIPTION_STYLE: TextDefaults = { size: 'sm', color: 'muted' };

export default createBlockToElementReducer<BlockDrawer['@block/drawer'], ElementDrawer>((input) => {
  const [subjectExpr, props] = input;
  const body = useWithBlock(props);

  // The open-state binding must resolve to a writable `Subject` — a drawer
  // has to be able to close itself. The activator (e.g. `@block/button`'s
  // `click` slot) supplies one; anything else is a wiring error.
  const [open, setOpen] = useBindableState<boolean>(subjectExpr, false);
  if (!setOpen) {
    throw new BlockDrawerSubjectError();
  }

  const id = useMemo(() => `drawer-${Math.random().toString(36).slice(2, 10)}`, []);

  const [title, description, size] = useAsyncValue([
    useExpressionValue<ResolvedTextInput>(props.title),
    useExpressionValue<ResolvedTextInput>(props.description),
    useExpressionValue<Size>(props.size),
  ]);

  return {
    '@element/drawer': {
      id,
      size: size ?? 'md',
      open,
      setOpen,
      children: open
        ? {
            title: textBlockWithDefaults(title ?? '', TITLE_STYLE),
            ...(description !== undefined &&
              description !== '' && {
                description: textBlockWithDefaults(description, DESCRIPTION_STYLE),
              }),
            body,
          }
        : null,
    },
  };
});
