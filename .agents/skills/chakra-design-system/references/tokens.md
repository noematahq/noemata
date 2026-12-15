# Token & recipe reference

Detailed values backing the conventions in `SKILL.md`. All of this is defined in
`packages/ui/src/theme.ts` and the `*_recipe.ts` / `*_styles.ts` files; this page
is a quick lookup so you don't have to read the source.

## Contents

- [Spacing scale](#spacing-scale)
- [Font sizes](#font-sizes)
- [Block Size / Spacing types](#block-size--spacing-types)
- [Brand color + semantic tokens](#brand-color--semantic-tokens)
- [Other tokens](#other-tokens)
- [textStyles / layerStyles / animationStyles](#composition-styles)
- [Recipe inventory](#recipe-inventory)
- [The empty-variant override pattern](#the-empty-variant-override-pattern)

## Spacing scale

`theme.tokens.spacing` (additive — Chakra's numeric scale still works, but write the names):

| name | value    | px  |
| ---- | -------- | --- |
| none | 0        | 0   |
| 2xs  | 0.125rem | 2   |
| xs   | 0.25rem  | 4   |
| sm   | 0.5rem   | 8   |
| md   | 0.75rem  | 12  |
| lg   | 1rem     | 16  |
| xl   | 1.5rem   | 24  |
| 2xl  | 2rem     | 32  |

Deliberately dense (`md=12px`). `spacingToGap` was deleted; block components pass
`Spacing` straight to `padding`/`gap`.

## Font sizes

`theme.tokens.fontSizes` — shifted down one step from Chakra's defaults so `md` is
14px (the body default). `2xl`+ keep Chakra's defaults.

| name | value    | px  |
| ---- | -------- | --- |
| 2xs  | 0.5rem   | 8   |
| xs   | 0.625rem | 10  |
| sm   | 0.75rem  | 12  |
| md   | 0.875rem | 14  |
| lg   | 1rem     | 16  |
| xl   | 1.125rem | 18  |

The `heading`, `body`, and `mono` roles resolve to `var(--font-mono)`. Import one
monospace `@noemata/ui/fonts/*.css` file to select that font. The `prose` role
resolves to `var(--font-prose)`, set by `@noemata/ui/fonts/inter.css`.

## Block Size / Spacing types

In `packages/frames-schema/src/blocks/nodes/blocks/constants.ts`:

- `Size = '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl'` — feeds `fontSize`
  (text block), icon size, button size. Default for text/button blocks is `sm`.
- `Spacing = Size | 'none'` — feeds padding/gap, backed by the named spacing tokens.

Clamp `2xs`/`2xl` when handing `Size` to a Chakra component with a narrower range:
Progress (`xs–xl`), Toggle/SegmentGroup (`xs–lg`). Pattern:
`size={size === '2xs' ? 'xs' : size === '2xl' ? 'xl' : size}` (also narrows the type).

## Brand color + semantic tokens

`brand.50…950` raw palette, hue `brand.500 = #FF0088`. Semantic surface tokens
mirror Chakra's palette contract so `colorPalette="brand"` resolves:

`brand.solid` (=500), `brand.contrast` (white), `brand.fg`, `brand.muted`,
`brand.subtle`, `brand.emphasized`, `brand.focusRing`.

Accessibility note: white on `brand.solid` (500) is ~3.7:1 (sub-AA for small text);
the `primary` button variant therefore fills with `brand.600` (~5:1).

## Other tokens

- `easings.emphasized` — `cubic-bezier(0.32, 0.72, 0, 1)`, the drawer cascade slide
  (referenced via `var(--chakra-easings-emphasized)`).
- `sizes.dropdownMinWidth` (10rem), `sizes.dropdownMaxHeight` (20rem) — for
  floating listboxes/dropdowns.
- `globalCss` sets the mono body font + a `_motionReduce` guard that neutralizes
  animations/transitions globally.

## Composition styles

- **textStyles** (`text_styles.ts`): `label` (xs/medium), `caption` (xs/muted),
  `code` (mono, fixed metrics).
- **layerStyles** (`layer_styles.ts`): `interactive` — cursor + token transition +
  `_hover`/`_active`/`_focusVisible` (focus ring not transitioned, for a11y).
- **animationStyles** (`animation_styles.ts`): `overlay-in` — subtle scale+fade,
  `fast`, for hand-built popovers.

`@noemata/ui` exports `textStyles`/`layerStyles`/`animationStyles` so the showcase
story can iterate them.

## Recipe inventory

| recipe     | type       | what it does                                                                                                                                                                                                                                                                                |
| ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `card`     | slotRecipe | variants `variant` (elevated/outline/subtle) × `size` (sm/md/lg); padding via `--card-padding`. `outline` draws its rule as an inside outline, with the border width reset to 0.                                                                                                            |
| `table`    | slotRecipe | variants `variant` (line/outline), `size`, **`density`** (comfortable/compact/condensed — owns cell/header padding, declared after `size` so it wins), plus `interactive`/`stickyHeader`/`showColumnBorder`. Default `density: compact`. No custom `striped` (Chakra's default handles it). |
| `button`   | recipe     | adds `primary` (brand.600 fill) / `secondary` (`bg.muted`) variants; default `size: sm`.                                                                                                                                                                                                    |
| `badge`    | recipe     | default `size: md` (a step larger than Chakra's `sm`).                                                                                                                                                                                                                                      |
| `input`    | recipe     | default `size: sm`.                                                                                                                                                                                                                                                                         |
| `combobox` | slotRecipe | default `size: sm` (its own scale, separate from input).                                                                                                                                                                                                                                    |
| `icon`     | recipe     | base `flexShrink: 0`; adds a `2xs` size (boxSize 2.5 = 10px).                                                                                                                                                                                                                               |
| `progress` | slotRecipe | track thickness on the 4px unit: `xs` 4, `sm` 8, `md` 12, `lg` 16, `xl` 20 (Chakra's `xs` 6 and `md` 10 are not multiples of 4).                                                                                                                                                            |

The Panel element renders through `Card.Root` and drives `--card-padding` from its
`spacing` prop. The Table element passes `density` to `Table.Root` (no inline
`px`/`py`).

## The empty-variant override pattern

To change a Chakra component's default size (or add a missing step) **without**
re-declaring all its size styles, declare the key with an empty body so the type
checker accepts `defaultVariants.size`; the real styles arrive via the deep merge:

```ts
export const inputRecipe = defineRecipe({
  variants: { size: { sm: {} } }, // empty: just declares the key
  defaultVariants: { size: 'sm' }, // type-checks; sm styles come from Chakra
});
```

Verified at runtime: the merged recipe keeps Chakra's `sm` padding/height while the
default flips to `sm`. Use the same trick for `badge` (default `md`) and to add
`icon`'s `2xs` step (which _does_ carry a real `boxSize`).
