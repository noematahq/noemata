import type { ControlVariant, Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementLink } from '@noemata/frames/shared/blocks/nodes/blocks/link/link_element.ts';
import type {
  BlockLinkInput,
  LinkDisplay,
} from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import type {
  BlockText,
  TextContentProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import { isResolvedFrameTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { normalizeBlockLink } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { RootFrameContext } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { boxElementProps, useBoxValues } from '../box/box_values.ts';
import { useLinkTarget } from './use_link_target.ts';

/**
 * Reducer for `@block/link`.
 *
 * Current-ness comes from the frame being rendered — `RootFrameContext`
 * carries its frame id — not from reading the URL. Both sides are
 * then produced by the same encoder, so a link and the route agree on spelling
 * by construction, and the answer holds in a notebook or a story where there is
 * no URL to read.
 */
export default createBlockToElementReducer<BlockLinkInput, ElementLink>((props) => {
  // Each target arm carries the target fields, link text, and link props.
  // Shorthand arms use the target value as the link text.
  const target = useMemo(() => normalizeBlockLink(props), [props]);
  const link = target.value;

  const boxValues = useBoxValues(link);
  const [resolvedTo, display, size, variant, rootFrame] = useAsyncValue([
    useLinkTarget(target),
    useExpressionValue<LinkDisplay>(link.display),
    useExpressionValue<Size>(link.size),
    useExpressionValue<ControlVariant>(link.variant),
    useOptionalContext(RootFrameContext),
  ]);
  const box = boxElementProps(useAsyncValue(boxValues), link.overflow);
  const frameId = rootFrame?.route?.frameId;
  const resolvedSize = size ?? 'sm';
  // Box props apply to the anchor; the text inside sizes to its content. The
  // `satisfies` makes a text prop missing from this list a type error.
  const children = useMemo((): BlockText => {
    const text = {
      text: link.text,
      size: resolvedSize,
      color: link.color,
      weight: link.weight,
      format: link.format,
      white_space: link.white_space,
      text_overflow: link.text_overflow,
      description: link.description,
    } satisfies Record<keyof TextContentProps, unknown>;
    return { '@block/text': { ...text, icon: link.icon === false ? undefined : link.icon } };
  }, [link, resolvedSize]);

  // A link is current when it addresses the frame on screen, exactly. Being an
  // ancestor of it is a different relation (`isFrameIdWithin`), which a
  // tab strip uses to pick its deepest matching trigger.
  const current =
    resolvedTo !== null &&
    isResolvedFrameTarget(resolvedTo) &&
    frameId !== undefined &&
    resolvedTo.frame_id === frameId;

  return {
    '@element/link': {
      to: resolvedTo,
      current,
      display: display ?? 'inline',
      size: resolvedSize,
      icon: link.icon === undefined,
      variant: variant ?? 'secondary',
      ...box,
      children,
    },
  };
});
