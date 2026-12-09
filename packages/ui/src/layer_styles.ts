import { defineLayerStyles } from '@chakra-ui/react';

/**
 * Layer styles only permit the `transition` shorthand — the longhand
 * `transition{Property,Duration,TimingFunction}` are not part of Chakra's
 * `LayerStyle` property set — so the shared `fast` duration / `ease-out`
 * easing tokens are referenced through their emitted CSS vars. The focus
 * outline is deliberately excluded so the keyboard ring appears instantly.
 */
const DURATION = 'var(--chakra-durations-fast)';
const EASING = 'var(--chakra-easings-ease-out)';
const INTERACTIVE_TRANSITION = ['background-color', 'border-color', 'color']
  .map((property) => `${property} ${DURATION} ${EASING}`)
  .join(', ');

/** The house clickable treatment; `interactive` exposes it verbatim, the row styles extend it. */
const INTERACTIVE = {
  cursor: 'pointer',
  transition: INTERACTIVE_TRANSITION,
  _hover: { bg: 'bg.muted' },
  _active: { bg: 'bg.emphasized' },
  _focusVisible: {
    outlineWidth: '2px',
    outlineStyle: 'solid',
    outlineColor: 'colorPalette.focusRing',
    outlineOffset: '1px',
  },
} as const;

/** {@link INTERACTIVE} plus the zag keyboard/pointer highlight (`data-highlighted`). */
const OPTION_ROW = {
  ...INTERACTIVE,
  _highlighted: { bg: 'bg.emphasized' },
} as const;

/**
 * Reusable visual treatments applied via the `layerStyle` prop.
 *
 * `interactive` is the house treatment for any clickable surface that isn't a
 * Chakra component with its own states — rows, cards, custom buttons. It gives
 * a consistent hover/press response and a keyboard-only focus ring. Pair it
 * with `_selected`/`aria-selected` for keyboard-navigated lists; the selected
 * background sits on top of the hover.
 */
export const layerStyles = defineLayerStyles({
  interactive: {
    description: 'Clickable surface: hover, press, and keyboard-focus feedback.',
    value: INTERACTIVE,
  },
  /**
   * The shared row treatment for dropdown option lists — the Option element's
   * combobox items and the timerange quick-range presets: interactive
   * hover/press feedback plus the zag keyboard/pointer highlight
   * (`data-highlighted`). Selection is marked by the host (a check indicator);
   * for the brand-accented form see {@link optionRowAccent}.
   */
  optionRow: {
    description: 'Dropdown option row: hover, press, and zag-highlight feedback.',
    value: OPTION_ROW,
  },
  /**
   * {@link optionRow} plus a `colorPalette` accent (tint, text, left bar) on
   * the checked entry — the timerange quick-range presets' "current selection"
   * treatment, and a future opt-in variant for the Option element. The accent
   * keys off `_checked` (`data-checked` / `data-state=checked`), NOT
   * `_selected` — zag mirrors the *keyboard highlight* into `aria-selected`,
   * which must stay neutral. The accent is declared last so it wins over
   * hover/highlight on the checked row. Hosts pick the palette
   * (`colorPalette="brand"`) themselves.
   */
  optionRowAccent: {
    description:
      'Dropdown option row with a colorPalette accent (tint + left bar) on the checked entry.',
    value: {
      ...OPTION_ROW,
      borderLeftWidth: '2px',
      borderLeftColor: 'transparent',
      _checked: {
        bg: 'colorPalette.muted',
        color: 'colorPalette.solid',
        borderLeftColor: 'colorPalette.solid',
      },
    },
  },
  /**
   * Hover fill for a ghost icon button sitting on the `bg.muted` top bar. Ghost's
   * default hover (`gray.subtle`) is the same colour as `bg.muted`, so it
   * vanishes on the bar (it only shows once the button is over the `bg` panel
   * surface). `bg.emphasized` reads against both the bar and that surface. The
   * press fill (ghost's default) already contrasts, so it is left alone.
   */
  barButton: {
    description: 'Ghost icon button on the bg.muted top bar: a hover fill that stays visible.',
    value: {
      _hover: { bg: 'bg.emphasized' },
    },
  },
});
