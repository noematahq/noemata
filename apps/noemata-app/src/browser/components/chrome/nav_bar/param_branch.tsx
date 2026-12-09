import { Spinner } from '@chakra-ui/react';
import { Fragment, useState, type ReactNode } from 'react';
import type { IconSource } from '@noemata/frames-store/icon_source.ts';
import type { FrameNavNode, FrameNavParam } from '@noemata/frames/shared/store/frame_nav_tree.ts';
import { formatDynamicSegment } from '@noemata/frames/shared/store/route_segment.ts';
import { useAmbientSearch } from '../../../pages/frame_detail/frame_url.ts';
import { DisclosureButton } from './disclosure_button.tsx';
import { NavRow } from './nav_row.tsx';
import { navLinkOptions } from './nav_link_options.ts';
import { navNodeIcon } from './nav_node_display.tsx';
import { useRouteFrames } from './use_route_frames.ts';

/**
 * A parameterized branch of the hierarchy — the entities behind a `{Param}`
 * segment (the services under `services`, the hosts under `hosts`).
 *
 * The entity the route names is always shown, opened, with its own subtree
 * below it: the route already names it, so placing it takes no lookup. Listing
 * the rest costs a query and waits for the branch to be expanded — the rail's
 * single DB-touching lookup, which aborts if the branch is collapsed before it
 * settles.
 *
 * An entity is a link when it has a page of its own and plain text when it does
 * not (a frame kept only as a view source); either way its subtree opens from
 * the chevron, so a pack that puts an entity's UI on its pages navigates like
 * one that gives the entity a page of its own.
 */
export function ParamBranch({
  param,
  depth,
  params,
  currentValue,
  iconOf,
  isNavigable,
  openId,
  childrenOf,
  renderSubtree,
}: {
  param: FrameNavParam;
  depth: number;
  /** Params bound by the rows above; each entity scopes its own subtree. */
  params: Record<string, string>;
  /** The entity the current route names, when it is in this branch. */
  currentValue: string | undefined;
  iconOf(node: FrameNavNode): IconSource | undefined;
  isNavigable(node: FrameNavNode): boolean;
  /** Id of the node the open route marks; an open section marks its page. */
  openId: string | undefined;
  /** The rows below `node` with `params` bound. */
  childrenOf(node: FrameNavNode, params: Record<string, string>): readonly FrameNavNode[];
  /** Renders nodes with the tree's own rows, avoiding a cyclic import. */
  renderSubtree(
    nodes: readonly FrameNavNode[],
    depth: number,
    params: Record<string, string>,
    current: boolean,
  ): ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const { instances, loading, failed } = useRouteFrames(param.node, params, expanded);
  const ambient = useAmbientSearch();
  // Written in its authored form — `{HostName}`, the way the route segment
  // reads on disk — so the row is recognizably a placeholder for many entities
  // rather than one oddly-named frame. It holds them, so it reads as a folder.
  const label = formatDynamicSegment(param.name);
  const entityNavigable = isNavigable(param.node);
  const nested = param.node.param;

  // The entity the route names starts open; the rest start closed. Either can
  // be overridden, so the branch never re-opens what the user just closed.
  const isOpen = (value: string) => overrides.get(value) ?? value === currentValue;
  const toggleInstance = (value: string) =>
    setOverrides((previous) => new Map(previous).set(value, !isOpen(value)));

  function instanceRow(value: string) {
    const current = value === currentValue;
    const scoped = { ...params, [param.name]: value };
    const children = childrenOf(param.node, scoped);
    const hasSubtree = children.length > 0 || nested !== undefined;
    const open = hasSubtree && isOpen(value);
    return (
      <Fragment key={value}>
        <NavRow
          depth={depth + 1}
          icon={navNodeIcon(param.node, iconOf(param.node))}
          label={value}
          target={entityNavigable ? navLinkOptions(param.node.id, scoped, ambient) : undefined}
          current={current && param.node.id === openId}
          onClick={!entityNavigable && hasSubtree ? () => toggleInstance(value) : undefined}
          trailing={
            hasSubtree ? (
              <DisclosureButton
                expanded={open}
                label={value}
                onToggle={() => toggleInstance(value)}
              />
            ) : undefined
          }
        />
        {open ? (
          <>
            {renderSubtree(children, depth + 2, scoped, current)}
            {nested ? (
              <ParamBranch
                param={nested}
                depth={depth + 2}
                params={scoped}
                currentValue={current ? params[nested.name] : undefined}
                iconOf={iconOf}
                isNavigable={isNavigable}
                openId={openId}
                childrenOf={childrenOf}
                renderSubtree={renderSubtree}
              />
            ) : null}
          </>
        ) : null}
      </Fragment>
    );
  }

  return (
    <>
      <NavRow
        depth={depth}
        muted
        icon={navNodeIcon({ id: param.node.id, kind: 'group' })}
        label={label}
        onClick={() => setExpanded(!expanded)}
        trailing={
          <DisclosureButton
            expanded={expanded}
            label={label}
            onToggle={() => setExpanded(!expanded)}
          />
        }
      />
      {currentValue === undefined ? null : instanceRow(currentValue)}
      {expanded && loading ? (
        <NavRow depth={depth + 1} muted icon={<Spinner size="xs" />} label="Loading…" />
      ) : null}
      {expanded && failed ? <NavRow depth={depth + 1} muted label="Could not load" /> : null}
      {expanded && !loading && !failed && instances.length === 0 && currentValue === undefined ? (
        <NavRow depth={depth + 1} muted label="No instances found" />
      ) : null}
      {expanded
        ? instances
            .map((instance) => instance[param.name] ?? '')
            .filter((value) => value !== currentValue)
            .map(instanceRow)
        : null}
    </>
  );
}
