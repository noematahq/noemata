import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  BackgroundColor,
  Rows,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type {
  BannerActions,
  BannerActionsAlign,
  BannerActionsProps,
  BlockBannerInput,
} from '@noemata/frames-schema/blocks/nodes/blocks/banner/banner_schema.ts';
import type { ResolvedTextInput } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type { ElementBox } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import { textBlockWithDefaults, type TextDefaults } from '../text/text_defaults.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';

/** Style of the title: semibold `md` text, the `@block/md` body size. */
const TITLE_STYLE: TextDefaults = { size: 'md', weight: 'semibold' };

/** Height of one `md` text line, used to center the icon on a title. */
const TITLE_LINE_HEIGHT: Rows = '6r';

/**
 * Normalize the `actions` slot to its object form. A bare block or expression
 * is the `block`; only the object form carries a `block` key, since a block is
 * keyed `@block/*` and an expression `@expr/*`.
 */
function normalizeActions(actions: BannerActions | undefined): Partial<BannerActionsProps> {
  if (actions === undefined) {
    return {};
  }
  if (isExpression(actions) || !('block' in actions)) {
    return { block: actions };
  }
  return actions;
}

/** The parts of a banner, resolved. */
interface BannerParts {
  icon: BlockBannerInput['icon'];
  title: Block | undefined;
  body: Block;
  actions: Block | undefined;
  actionsAlign: BannerActionsAlign;
}

/**
 * Lays out the banner content: the icon and a column of title and body, with
 * the actions beside the column (vertically centered) or at the end of it.
 * With a title, the icon is vertically centered on the title's line.
 */
function bannerContent({ icon: iconType, title, body, actions, actionsAlign }: BannerParts): Block {
  const textItems: Block[] = [];
  if (title !== undefined) {
    textItems.push(title);
  }
  textItems.push(body);
  const below = actions !== undefined && actionsAlign === 'bottom';
  if (below) {
    textItems.push({ '@block/row': { justify_content: 'end', items: [actions] } });
  }

  const mainItems: Block[] = [];
  if (iconType !== undefined) {
    const icon: Block = { '@block/icon': { icon_type: iconType, size: 'md' } };
    mainItems.push(
      title === undefined
        ? icon
        : { '@block/row': { height: TITLE_LINE_HEIGHT, align_items: 'center', items: [icon] } },
    );
  }
  mainItems.push({ '@block/column': { gap: 'xs', width: 'fill', items: textItems } });

  const rowItems: Block[] = [
    { '@block/row': { gap: 'sm', align_items: 'start', width: 'fill', items: mainItems } },
  ];
  if (actions !== undefined && !below) {
    rowItems.push(actions);
  }
  return { '@block/row': { gap: 'sm', align_items: 'center', items: rowItems } };
}

/**
 * Reducer for `@block/banner`. Renders an `@element/box` with the `note` role,
 * the `color` tint, and a border, around a row of the icon, the title and
 * body, and the actions. `default` renders the neutral `muted` surface, and
 * `muted` adds muted text.
 */
export default createBlockToElementReducer<BlockBannerInput, ElementBox>((props) => {
  const body = useWithBlock(props);
  const { block: actionsBlock, align: actionsAlign } = normalizeActions(props.actions);
  const [color, title, actions, align] = useAsyncValue([
    useExpressionValue<BackgroundColor>(props.color),
    useExpressionValue<ResolvedTextInput>(props.title),
    useExpressionValue<Block>(actionsBlock),
    useExpressionValue<BannerActionsAlign>(actionsAlign),
  ]);

  const content = useMemo(
    () =>
      bannerContent({
        icon: props.icon,
        title: textBlockWithDefaults(title, TITLE_STYLE),
        body,
        actions,
        actionsAlign: align ?? 'center',
      }),
    [props.icon, title, body, actions, align],
  );

  const tone = color ?? 'default';
  return {
    '@element/box': {
      role: 'note',
      padding: 'md',
      backgroundColor: tone === 'default' ? 'muted' : tone,
      ...(tone === 'muted' && { color: 'muted' }),
      border: true,
      children: content,
    },
  };
});
