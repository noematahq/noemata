import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  Height,
  Spacing,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Element output for `@element/sidebar`.
 *
 * `children` is the body block (`null` only when no child is supplied); it is
 * always emitted so the component can keep it mounted and merely hide it while
 * collapsed. `open` drives the collapse toggle; `setOpen` is omitted when the
 * binding is read-only, in which case the component hides the toggle. `icon` is
 * the resolved collapsed-state glyph; `padding`/`width`/`height` carry the
 * resolved box options.
 */
interface ElementSidebarInput {
  title?: string;
  open: boolean;
  setOpen?: StateSetter<boolean>;
  icon: string;
  padding: Spacing;
  width?: Width;
  height?: Height;
  children: Block | null;
}

export type ElementSidebar = {
  '@element/sidebar': ElementSidebarInput;
};
