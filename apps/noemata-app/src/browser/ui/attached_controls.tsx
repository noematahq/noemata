import { Button, type ButtonProps } from '@chakra-ui/react';
import { forwardRef } from 'react';
import { IconButton, type IconButtonProps } from './icon_button.tsx';

/**
 * The attached-segment look shared by every flavor: square, outlined, and
 * filled like an input so the group reads as one bordered control. Outline's
 * fill is transparent; fill it like the input (`colorPalette` still drives the
 * border and content).
 */
const ATTACHED_SEGMENT_LOOK = {
  variant: 'outline',
  bg: 'bg.panel',
  borderRadius: 'none',
} as const;

/**
 * The look plus the affordances of a control. The fill above lands in a later
 * cascade layer than the recipe, so it would swallow the recipe's hover —
 * restate the hover here so it wins.
 */
const ATTACHED_SEGMENT_PROPS = {
  ...ATTACHED_SEGMENT_LOOK,
  _hover: { bg: 'colorPalette.subtle' },
} as const;

/**
 * The look plus the affordances of a select, such as the timerange compare
 * menu: hovered or open, the border takes the `border.emphasized` color of an
 * input that opens a popup, and the fill stays.
 */
const ATTACHED_SELECT_PROPS = {
  ...ATTACHED_SEGMENT_LOOK,
  _hover: { bg: 'bg.panel', borderColor: 'border.emphasized' },
  _expanded: { bg: 'bg.panel', borderColor: 'border.emphasized' },
} as const;

/** The look with no affordances, for a segment that isn't a control. */
const ATTACHED_LABEL_PROPS = {
  ...ATTACHED_SEGMENT_LOOK,
  cursor: 'default',
} as const;

/**
 * Glyph size (a `boxSize` token) per button size — one step below the round
 * `IconButton`'s fill-the-circle scale, matching the icons inside inputs
 * (e.g. the timerange trigger's clock) so a group's glyphs read as one set.
 */
const GLYPH_BOX_SIZE: Record<string, string> = {
  xs: '3.5',
  sm: '4',
  md: '5',
  lg: '6',
};

/**
 * An icon-button segment of an attached control group, with the glyph
 * scaled to input-icon size (see {@link ATTACHED_SEGMENT_PROPS} for the
 * shared look). A caller-supplied `css` with its own `& svg` replaces
 * the glyph size — restate `boxSize` there (the refresh button's spin
 * does).
 */
export const AttachedIconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  function AttachedIconButton({ css, size = 'sm', ...rest }, ref) {
    const glyph = typeof size === 'string' ? GLYPH_BOX_SIZE[size] : undefined;
    return (
      <IconButton
        ref={ref}
        {...ATTACHED_SEGMENT_PROPS}
        size={size}
        css={{ ...(glyph ? { '& svg': { boxSize: glyph } } : undefined), ...css }}
        {...rest}
      />
    );
  },
);

/**
 * A text-button segment of an attached control group — the same
 * treatment as {@link AttachedIconButton}, for segments whose content
 * is a label rather than a glyph (e.g. a filter pill's clickable
 * predicate).
 */
export const AttachedButton = forwardRef<HTMLButtonElement, ButtonProps>(
  function AttachedButton(props, ref) {
    return <Button ref={ref} {...ATTACHED_SEGMENT_PROPS} {...props} />;
  },
);

/**
 * A segment that opens a list of options, styled like the inputs that open a
 * popup (see {@link ATTACHED_SELECT_PROPS}).
 */
export const AttachedSelectButton = forwardRef<HTMLButtonElement, ButtonProps>(
  function AttachedSelectButton(props, ref) {
    return <Button ref={ref} {...ATTACHED_SELECT_PROPS} {...props} />;
  },
);

/**
 * A read-only text segment of an attached control group: the same shape and
 * shared seam as {@link AttachedButton} with none of its affordances — for a
 * label naming something the group can't act on (a filter whose predicate the
 * bar cannot edit). A `span`, so it stays out of the tab order; pass `title`
 * for the full text when the label truncates.
 */
export function AttachedLabel(props: ButtonProps) {
  return <Button as="span" {...ATTACHED_LABEL_PROPS} {...props} />;
}
