import { isValidElement } from 'react';
import type { ReactNode } from 'react';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementFragment } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';

/**
 * Renders `@element/fragment` — its children, and no DOM of its own.
 *
 * The snapshot inlines a fragment's children into the parent wherever the
 * position holds several nodes, so a fragment reaches a slot only where the
 * position holds exactly one: the snapshot root, and deferred work that resolved
 * to a fragment. Keyed children arrive as a record; its keys name slots on a
 * parent element and there is none here, so the values render in order (each
 * child already carries its node-id key).
 */
export const FragmentComponent: ComponentElement<ElementFragment> = ({ children }) => (
  <>{isKeyedChildren(children) ? Object.values(children) : children}</>
);

/** Children keyed by slot name, rather than one node or a list of them. */
function isKeyedChildren(children: unknown): children is Record<string, ReactNode> {
  return isPlainObject(children) && !isValidElement(children);
}
