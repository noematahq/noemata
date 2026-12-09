import { normalizePageContent } from '@noemata/frames/shared/document/page_definition.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { BlockOutletInput } from '@noemata/frames-schema/blocks/nodes/blocks/outlet/outlet_schema.ts';
import { pageOf } from '../../../../document/route_document.ts';
import type { NodeResolution } from '../../../runtime/reducer.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { RouteDescentContext, ROUTE_DESCENT_CONTEXT_KEY } from '../../../runtime/route_context.ts';
import { usePublishContext } from '../context/use_extended_values.ts';
import { pageContextEntries, useResolvedPage } from './use_resolved_page.ts';

/** Renders the route section in scope and publishes the page's template context. */
export default {
  reduce(_props: BlockOutletInput): NodeResolution {
    const entry = useAsyncValue(useOptionalContext(RouteDescentContext));
    const resolvedPage = useResolvedPage(entry?.frameId);

    const extend = useMemo<Record<string, Expression>>(
      () => ({
        ...(resolvedPage ? pageContextEntries(resolvedPage) : null),
        // Published even when nothing is in scope, so an outlet inside the
        // section sees the absence rather than this level's own entry.
        [ROUTE_DESCENT_CONTEXT_KEY]: expr('@expr/literal', null),
      }),
      [resolvedPage],
    );
    const context = usePublishContext(extend);

    const children = useMemo(
      () =>
        entry && resolvedPage
          ? {
              [entry.section]: normalizePageContent(pageOf(resolvedPage.document, entry.section), {
                nested: true,
              }),
            }
          : null,
      [entry, resolvedPage],
    );

    return { children, context };
  },
};
