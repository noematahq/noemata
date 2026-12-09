import { stringify } from '@noemata/std/stringify.ts';
import { viewScopeRecord } from '../view/model/view_scope.ts';
import type { ViewInstanceBody } from '../view/model/view_instance_node.ts';
import type { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import { recordEventIdOfText } from './records/record_ids.ts';

/**
 * The hash of the query semantics of the view that `snapshot` hosts, or
 * `null` without a host route. The store computes the hash once per host
 * route (`ViewInstanceRoute.viewHash`), so the workflows and the resource
 * entries of one host frame read one hash. `snapshot` is a view instance, or
 * what the store resolves for the host frame of a file
 * (`FrameStore.resolveHostRoute`).
 */
export function workflowViewHash(snapshot: Pick<ViewInstanceBody, 'route'>): string | null {
  return snapshot.route?.viewHash ?? null;
}

/**
 * The hash of the view text of `invocation` on the host frame `frame`
 * ({@link workflowViewText}): the `viewHash` of the host route that binds
 * `invocation`.
 */
export function hostViewHash(invocation: ViewInvocationNode, frame: string): string {
  return recordEventIdOfText(viewText(invocation, frame));
}

/**
 * Returns stable JSON containing the borrowed query definitions and bound
 * parameters, excluding presentation, or `null` without a host route.
 * `snapshot` is a view instance, or what the store resolves for the host
 * frame of a file (`FrameStore.resolveHostRoute`).
 * The JSON contains `{ frame, scope, documents }`; each document contains
 * `{ id, inline_views, scope, view }`. Frame documents retain the text of
 * `scope` and `view`. `inline_views` contains enabled inline views by name and
 * is omitted when the frame has none.
 */
export function workflowViewText(snapshot: ViewInstanceBody): string | null {
  const { invocation, route } = snapshot;
  return route === null ? null : viewText(invocation, route.fileFrame.frameDocumentId);
}

/**
 * The view text of `invocation` on the host frame `frame`.
 * @throws {TypeError} for an invocation of the empty view, which no frame hosts.
 */
function viewText(invocation: ViewInvocationNode, frame: string): string {
  const { view } = invocation.parameterized;
  if (view === null) {
    throw new TypeError('The invocation of a host route has a view node.');
  }
  const entries = [...view.closure]
    .sort(([a], [b]) => a.localeCompare(b))
    // The kept text is `{"scope":…,"view":…}` or `{"view":…}`; `id` and `inline_views` sort first.
    .map(([id, { document, inlineViews: views }]) => {
      const inline =
        views.size === 0 ? '' : `"inline_views":${stringify(Object.fromEntries(views))},`;
      return `{"id":${JSON.stringify(id)},${inline}${document.definitionNode.viewSemanticsText.slice(1)}`;
    });
  const scope = stringify(viewScopeRecord(invocation.parameterized.scope, invocation.values));
  return `{"documents":[${entries.join(',')}],"frame":${JSON.stringify(frame)},"scope":${scope}}`;
}

/** The parsed JSON of a {@link workflowViewText} result, or `null` for `null`. */
export function parsedViewText(text: string | null): unknown {
  return text === null ? null : JSON.parse(text);
}
