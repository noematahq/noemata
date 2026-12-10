import type { BlockRedirectProps } from '@noemata/frames-schema/blocks/nodes/blocks/redirect/redirect_schema.ts';
import type { ElementRedirect } from '@noemata/frames/shared/blocks/nodes/blocks/redirect/redirect_element.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useRowLinkTarget } from '../link/use_link_target.ts';

/** Resolves the redirect target and optional notification. */
export default createBlockToElementReducer<BlockRedirectProps, ElementRedirect>((props) => {
  const notify = props.notify === undefined ? null : fromExternalVariant(props.notify);
  const [to, message] = useAsyncValue([
    useRowLinkTarget(props.target),
    useExpressionValue<string>(notify?.value.message),
  ]);
  return {
    '@element/redirect': {
      to,
      notify: notify === null || message === undefined ? null : { level: notify.type, message },
    },
  };
});
