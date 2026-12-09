import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';

/**
 * Element output for `@element/lazy`.
 *
 * `children` is the placeholder until the component reports the block scrolled
 * into view, and the deferred child from then on — the other one is never
 * emitted, so its subtree is never reduced. `visible` says which it is, and
 * gates the component's observer.
 *
 * `setVisible` is one-way. The component calls it once on intersection and
 * stops observing; there is no path back to `false`, so a mounted child keeps
 * its state when it scrolls back out.
 */
interface ElementLazyInput {
  visible: boolean;
  setVisible: StateSetter<boolean>;
  children: Block | null;
}

export type ElementLazy = {
  '@element/lazy': ElementLazyInput;
};
