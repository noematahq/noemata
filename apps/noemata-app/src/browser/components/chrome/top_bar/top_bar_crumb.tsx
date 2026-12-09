import { useEffect } from 'react';
import { useStores } from './top_bar_hooks.ts';

/**
 * Registers a breadcrumb at an explicit depth and renders nothing.
 *
 * `TopBarScope` builds the trail by nesting, which puts the content below it at
 * a tree position that depends on how many crumbs sit above: add one and React
 * sees the content at a new position, unmounts it, and mounts it again. Use
 * this where the trail's length varies while the content stays the same — a
 * page and its sections differ by one crumb — and give the content a fixed
 * depth of its own.
 */
export function TopBarCrumb({
  depth,
  label,
  href,
}: {
  depth: number;
  label: string;
  href?: string;
}) {
  const { crumbs } = useStores();

  useEffect(() => {
    crumbs.set(depth, { label, href });
    return () => crumbs.delete(depth);
  }, [crumbs, depth, label, href]);

  return null;
}
