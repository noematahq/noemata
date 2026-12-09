import { useContext } from 'react';
import type { ResolvedBreadcrumb } from '@noemata/frames/shared/store/frame_store.ts';

import { TopBarCrumb } from '../../components/chrome/top_bar/top_bar_crumb.tsx';
import { DepthContext } from '../../components/chrome/top_bar/top_bar_hooks.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { buildFrameHref, useAmbientSearch } from './frame_url.ts';

/**
 * Register the breadcrumb chain resolved by the frame store (leaf excluded),
 * and render `children` at the depth below it. The resolver already matched the
 * route and read each ancestor's title, so this component performs no fetching
 * — it only registers titles and hrefs.
 *
 * Each crumb carries the title its own route shows, so following one lands on a
 * page with the name the crumb had. A crumb gets an href when that route renders
 * a page; the top bar renders an href-less crumb as plain text, so an ancestor
 * kept only as a view source names the trail without offering a link that would
 * 404.
 *
 * Ancestors are registered root-first as siblings of `children` rather than
 * wrapped around it, so `children` keeps one tree position however long the
 * trail is. Wrapping would remount it whenever a crumb is added or dropped —
 * which a page and its sections do on every crossing between them, tearing down
 * the engine and re-running the page's queries.
 */
export function FrameAncestorBreadcrumbs({
  breadcrumbs,
  children,
}: {
  breadcrumbs: readonly ResolvedBreadcrumb[];
  children: React.ReactNode;
}) {
  const { frameTitles } = useWorkspaceContext();
  const base = useContext(DepthContext);
  const ambient = useAmbientSearch();
  return (
    <>
      {breadcrumbs.map((crumb, index) => (
        <TopBarCrumb
          key={base + index}
          depth={base + index}
          label={frameTitles.render(crumb.title, crumb.params)}
          href={crumb.rendersPage ? buildFrameHref(crumb.frameId, ambient) : undefined}
        />
      ))}
      <DepthContext.Provider value={base + breadcrumbs.length}>{children}</DepthContext.Provider>
    </>
  );
}
