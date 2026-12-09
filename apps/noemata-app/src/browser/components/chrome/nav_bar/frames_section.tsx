import { Box } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import type { IconSource } from '@noemata/frames-store/icon_source.ts';
import type { FrameNavMatch, FrameNavNode } from '@noemata/frames/shared/store/frame_nav_tree.ts';
import { useAmbientSearch } from '../../../pages/frame_detail/frame_url.ts';
import { useWorkspaceContext } from '../../../workspace/use_workspace_context.ts';
import { DisclosureButton } from './disclosure_button.tsx';
import { NavRow } from './nav_row.tsx';
import { navLinkOptions } from './nav_link_options.ts';
import { navNodeIcon } from './nav_node_display.tsx';
import { ParamBranch } from './param_branch.tsx';

function NavTreeRows({
  nodes,
  depth,
  isExpanded,
  toggle,
  titleOf,
  iconOf,
  isNavigable,
  onCurrentBranch,
  openId,
  childrenOf,
  current,
  params,
}: {
  nodes: readonly FrameNavNode[];
  depth: number;
  isExpanded(id: string): boolean;
  toggle(id: string): void;
  titleOf(node: FrameNavNode): string;
  iconOf(node: FrameNavNode): IconSource | undefined;
  isNavigable(node: FrameNavNode): boolean;
  /** Whether the current route descends through this node. */
  onCurrentBranch(id: string): boolean;
  /** Id of the node the open route marks; an open section marks its page. */
  openId: string | undefined;
  /** The rows below `node` with `params` bound; see {@link FramesSection}. */
  childrenOf(node: FrameNavNode, params: Record<string, string>): readonly FrameNavNode[];
  /** Whether these rows belong to the entities the current route names. */
  current: boolean;
  /** Params scoping these rows — an entity's subtree binds that entity. */
  params: Record<string, string>;
}) {
  const ambient = useAmbientSearch();
  const renderSubtree = (
    children: readonly FrameNavNode[],
    childDepth: number,
    childParams: Record<string, string> = params,
    childCurrent: boolean = current,
  ) => (
    <NavTreeRows
      nodes={children}
      depth={childDepth}
      isExpanded={isExpanded}
      toggle={toggle}
      titleOf={titleOf}
      iconOf={iconOf}
      isNavigable={isNavigable}
      onCurrentBranch={onCurrentBranch}
      openId={openId}
      childrenOf={childrenOf}
      current={childCurrent}
      params={childParams}
    />
  );

  return (
    <>
      {nodes.map((node) => {
        const expanded = isExpanded(node.id);
        const label = titleOf(node);
        const children = childrenOf(node, params);
        // A parameterized branch is expandable too, so a node that only holds
        // one (`services` → `{ServiceName}`) is still a way in rather than a
        // dead row.
        const expandable = children.length > 0 || node.param !== undefined;
        // A node with no page of its own is a waypoint, not a destination: its
        // label toggles the branch instead of linking somewhere that 404s.
        const navigable = isNavigable(node);
        return (
          <Box key={node.id}>
            <NavRow
              depth={depth}
              icon={navNodeIcon(node, iconOf(node))}
              label={label}
              muted={!navigable}
              // Targeted with bound params, not just the id: two entities share
              // a route, so only the params tell the rows apart — for the
              // router's active marking as much as for navigation.
              target={navigable ? navLinkOptions(node.id, params, ambient) : undefined}
              current={current && node.id === openId}
              onClick={navigable || !expandable ? undefined : () => toggle(node.id)}
              trailing={
                expandable ? (
                  <DisclosureButton
                    expanded={expanded}
                    label={label}
                    onToggle={() => toggle(node.id)}
                  />
                ) : undefined
              }
            />
            {expanded ? (
              <>
                {renderSubtree(children, depth + 1)}
                {node.param ? (
                  <ParamBranch
                    param={node.param}
                    depth={depth + 1}
                    params={params}
                    // Only the branch the route descends names a current entity.
                    currentValue={
                      onCurrentBranch(node.param.node.id) ? params[node.param.name] : undefined
                    }
                    iconOf={iconOf}
                    isNavigable={isNavigable}
                    openId={openId}
                    childrenOf={childrenOf}
                    renderSubtree={renderSubtree}
                  />
                ) : null}
              </>
            ) : null}
          </Box>
        );
      })}
    </>
  );
}

/**
 * The workspace's frame hierarchy, and the rail's answer to "where am I".
 *
 * The branch leading to the current route is expanded on arrival, so the tree
 * opens onto the current frame and the pages beside it without the user
 * hunting for them. Expanding or collapsing anything by hand overrides that
 * for as long as the rail is mounted, so the tree never re-opens what the user
 * just closed.
 *
 * A parameterized segment appears as its own branch rather than a path to
 * descend, since its entities come from the data, not the files.
 *
 * Expanded frame rows sort inherited routes with their own children. The root's
 * inherited routes appear at the top level. Pages, groups, and routed files
 * have no inherited routes.
 */
export function FramesSection({
  nodes,
  childrenOf,
  titleOf,
  iconOf,
  isNavigable,
  location,
}: {
  nodes: readonly FrameNavNode[];
  childrenOf(node: FrameNavNode, params: Record<string, string>): readonly FrameNavNode[];
  titleOf(node: FrameNavNode): string | undefined;
  iconOf(node: FrameNavNode): IconSource | undefined;
  isNavigable(node: FrameNavNode): boolean;
  location: FrameNavMatch | null;
}) {
  const { frameTitles } = useWorkspaceContext();
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const currentBranch = useMemo(
    () => new Set((location?.chain ?? []).map((node) => node.id)),
    [location],
  );
  const onCurrentBranch = (id: string) => currentBranch.has(id);

  const isExpanded = (id: string) => overrides.get(id) ?? onCurrentBranch(id);

  const toggle = (id: string) =>
    setOverrides((previous) => {
      const next = new Map(previous);
      next.set(id, !isExpanded(id));
      return next;
    });

  const params = location?.params ?? {};
  return (
    <NavTreeRows
      nodes={nodes}
      depth={0}
      params={params}
      isExpanded={isExpanded}
      toggle={toggle}
      // An entity frame's title is usually `{{ServiceName}}`, so it only reads
      // as a name once the route's params are substituted in.
      titleOf={(node) => frameTitles.render(titleOf(node) ?? node.segment, params)}
      iconOf={iconOf}
      isNavigable={isNavigable}
      onCurrentBranch={onCurrentBranch}
      openId={location?.chain.at(-1)?.id}
      childrenOf={childrenOf}
      current
    />
  );
}
