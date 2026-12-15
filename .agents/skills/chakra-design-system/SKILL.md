---
name: chakra-design-system
description: >-
  Noemata's Chakra UI v3 design-system conventions — semantic tokens, the named
  spacing scale, recipes, textStyles/layerStyles/animationStyles, primary/secondary
  buttons, Size/Spacing block tokens, and the typegen wiring. Use this whenever
  writing or reviewing ANY UI/styling code in this repo: Chakra components,
  padding/margin/gap, colors, fonts, borders, buttons, icons, recipes, or theme
  tokens. ALWAYS consult it before writing a literal px/rem/hex value, an inline
  `_hover`/`transition`, or `useColorModeValue`. Use the existing token-based
  alternatives where they fit.
---

# Noemata Chakra UI v3 design system

The UI uses a centralized Chakra v3 `system` for color, type, spacing,
interaction, and motion. Most styling work here means choosing a token or
recipe instead of writing CSS values.

## Where it lives

- `packages/ui/src/theme.ts` — assembles the exported `system` via
  `createSystem(defaultConfig, config)`. It's pure assembly: tokens +
  semanticTokens + textStyles/layerStyles/animationStyles + recipes.
- One thing per file: `text_styles.ts`, `layer_styles.ts`, `animation_styles.ts`,
  and `{card,table,button,badge,input,combobox,icon}_recipe.ts`.
- `@noemata/ui` exports `system` (and the style maps). Every app render and every
  Storybook story renders through `<ChakraProvider value={system}>`. Components
  rendered there inherit the theme.

## The golden rule

Before you type a hex, px, rem, an inline `_hover`/`transition`, or
`useColorModeValue`, check whether a token, `textStyle`, `layerStyle`,
`colorPalette` role, or recipe variant already expresses it. Literals are the
exception — reserve them for things the scale genuinely can't express (canvas
math, an exact overlay-alignment metric). When you do use one, it should be
obvious _why_ it isn't a token.

## Spacing — a named scale

Padding / margin / gap use **named** tokens, not numbers:

| token | px  | token | px  |
| ----- | --- | ----- | --- |
| none  | 0   | lg    | 16  |
| 2xs   | 2   | xl    | 24  |
| xs    | 4   | 2xl   | 32  |
| sm    | 8   |       |     |
| md    | 12  |       |     |

Write `padding="md"`, `gap="sm"`, `mt="xs"` — not `padding="3"`. The scale is
deliberately **dense** (`md=12px`, not 16) so the data-first UI's common values
map 1:1. The block-level `Spacing` type (frames) _is_ this scale; block
components pass it straight to Chakra (`padding={padding}`) — there is no
`spacingToGap` converter. For a rare in-between value with no token (10/20/28px),
snap to the nearest named step. The shared scale keeps spacing consistent and
lets the system adjust density in one place.

## Rows and columns — the 4px unit

Fixed width and height values use whole 4px steps (`spacing.1`).

- Authored `width` accepts `auto`, `fill`, or a column count such as `60c`.
  Authored `height` accepts `auto`, `fill`, or a row count such as `24r`.
- Use `dimensionStyles` for Chakra styles, `stepsLength` for CSS lengths, and
  `stepsToPx` when an API requires pixel values.
- `2xs` is 2px and is for horizontal spacing. Use it for `px`, `ml`, `columnGap`,
  or the gap in a row. Do not use it for vertical spacing, column gaps, or block
  padding. The ESLint rule checks Chakra props; block schemas check authored props.
- Use `lineHeights` tokens (`shorter`, `short`, `moderate`, `tall`, `taller`).
  They are rem lengths on the 4px step. The default line height rounds `1.5em`
  up to a 4px multiple. Avoid unitless line heights and pixel values off the step.
- For rules on auto-height boxes, use an inset outline, inset shadow, or background
  gradient. Borders add to the box dimensions; use them on fixed-height boxes.
- Plot margins, tick lengths, tick gaps, and axis-title offsets are defined in
  `plot/plot_margins.ts`. Pass those margins to both Plot and `facetRowsHeight`.
- Containers that align parts across children use CSS grid and subgrid. Use
  `trackChildStyles` from `util/track_children.ts` for shared child columns.
- For scroll areas with uniform rows, use `rowsRemainder` to size a trailing
  strip and `wholeRowsHeight` to cap the scroll area at a row boundary. Tables
  also use `scroll-snap-type: y mandatory` to align rows at rest.
- Give sticky table elements the host surface with
  `var(--surface, var(--chakra-colors-bg))`. Card variants and the drawer set
  `--surface` when they paint a background.

> **Gotcha — spacing names ≠ size names.** The named scale above only means these
> px values on **spacing props** (`padding`/`margin`/`gap`/`p`/`m`/`mt`/…). On a
> **size prop** (`width`/`height`/`minH`/`maxW`/`boxSize`/…) the same name resolves
> against Chakra's separate **`sizes`** scale, where `lg = 32rem (512px)`,
> `md = 28rem`, etc. — container widths, not 16px. So `minH="lg"` silently reserves
> **512px**, not 16px. To reserve a small height: use a CSS unit (`minH="1lh"` for
> one line of text — intent-revealing, font-relative), or the numeric scale
> (`minH="6"` = 1.5rem, which `sizes` shares with spacing). Never reach for a named
> spacing token on a size prop expecting its spacing px.

## Colors

Prefer **semantic tokens**, which already carry their light/dark values:

- foreground: `fg`, `fg.muted`, `fg.subtle`, `fg.inverted`, `fg.error|warning|success`
- surface: `bg`, `bg.subtle|muted|emphasized|panel|inverted`
- border: `border`, `border.emphasized`
- palette surface roles: `colorPalette.{solid,contrast,fg,muted,subtle,emphasized,focusRing}`

Don't reach for raw palette refs (`blue.600`, `white`) or `useColorModeValue` — a
semantic token's `{ base, _dark }` is the v3 light/dark switch. To accent a region,
wrap it in `colorPalette="blue"` (etc.) and use the surface roles. The palette
then follows the active theme.

**Brand** (`#FF0088`) is reserved for the **primary call-to-action only** — it is
_not_ the global default `colorPalette` (that stays neutral gray). Use it
deliberately. The one surface exception is the user prompt in a session
transcript, which mixes 4% brand into `bg.subtle` (`session_component.tsx`); keep
any other brand tint at that strength or lighter.

## Buttons — primary / secondary

`button_recipe.ts` adds two semantic variants on top of Chakra's built-ins
(`solid/subtle/surface/outline/ghost/plain` stay available):

```tsx
<Button variant="primary">Save</Button>     {/* brand fill, one per view */}
<Button variant="secondary">Cancel</Button>  {/* neutral bg.muted companion */}
```

`primary` fills with `brand.600` (not 500) so white label text clears WCAG AA
(~5:1). The default button size is `sm` (denser than Chakra's `md`). Both
fills come from `filled_surface.ts` (`PRIMARY_FILL`, `SECONDARY_FILL`), which
checkboxes share: `<Checkbox.Root variant="primary">` fills a checked box with
the brand color, and `secondary` is the default. Render the box with
`CheckboxControl` (`ui/checkbox_control.tsx`), not a bare `Checkbox.Control`.

- **Control heights:** `CONTROL_HEIGHT` (`@noemata/ui`) is the height per size
  for buttons, inputs, comboboxes, segment groups, and `TypeaheadInput`
  (`sm` = 28px). New control recipes use its height and the text style for the
  same size.
- **Links:** `variant="link"` on `Button asChild` is the text link
  (`@block/link`) and is as tall as its text. `LINK_STYLE` holds its color and
  inset-shadow underline for surfaces that style plain anchors, such as
  Markdown prose. A stretched link that covers a host goes in `LinkOverlay` so
  it renders as a plain anchor.
- **Icon beside text:** `iconTextStyle(size)` (`@noemata/ui`) returns the text
  style, gap, and icon size for a container. Button sizes and `@block/text` use
  it. Render the icon and label with `IconText` (`elements/util/icon_text.tsx`).
- **Box props:** render an element's box props with `BoxView`
  (`elements/util/box_view.tsx`), or `useBoxView` on a host such as `Button asChild`.
- **Icon button glyphs:** a container sizes the glyphs of the `IconButton`s
  inside it by setting `ICON_BUTTON_GLYPH_VAR` (`ui/icon_button_glyph.ts`), as
  the top bar does.

## Typography

- The `heading`, `body`, and `mono` roles use `--font-mono`. The `prose` role
  uses `--font-prose` for Markdown and textareas. Import
  `@noemata/ui/fonts/inter.css` to set `--font-prose`. Set
  `fontFamily="mono"` on a textarea that needs monospace metrics. Blocks
  rendered inside prose use `body`; headings inside prose use `heading`.
  `fontSizes` are shifted down one step (default `md` = 14px), plus a `2xs`
  (8px).
- Use `textStyle="label|caption|code"` (from `text_styles.ts`) for repeated
  size+weight+color combos instead of re-specifying them inline.

## Interaction & motion

- **Any bare clickable** (a row, card, or `div` with `onClick`) →
  `layerStyle="interactive"`. It gives hover + press + keyboard-focus feedback
  with token-based timing. Don't hand-roll `cursor`/`_hover`/`transition`.
- **Hand-built popovers** mounted on open → `animationStyle="overlay-in"`.
  Chakra's own overlays (Popover/Menu/Dialog/Tooltip) already animate via recipes.
- Use `durations.fast` and `easings.ease-out` for motion. A global
  `_motionReduce` guard in `globalCss` disables motion for users who opt out.
- **Focus**: inputs **recolor their 1px border** on focus (the `input` recipe
  sets `focusVisibleRing: none` + a `_focusVisible` border) rather than adding an
  inset ring. Set a custom bordered input container's `_focusWithin` border to
  `colorPalette.focusRing`.

## Sizes (block `Size`)

The frames `Size` type = `2xs | xs | sm | md | lg | xl | 2xl`, matching Chakra's
`fontSize`/icon/button scales, so it passes straight to those props. **Gotcha:**
some Chakra components have a _narrower_ size range (Progress `xs–xl`,
Toggle/SegmentGroup `xs–lg`) — clamp `2xs`/`2xl` when passing `Size` to them.

## Recipes — extending Chakra without rewriting it

- **Change a default size/variant without redefining its styles:** declare an
  empty `variants.size.{key}: {}` so `defaultVariants.size` type-checks; the real
  styles come from Chakra's recipe via the deep merge in `createSystem`. (See
  `badge`/`input`/`icon` recipes.)
- **When two variants set the same property** (e.g. table `size` _and_ `density`
  both touch cell padding), declare the winner **last** in the `variants` object —
  Panda applies variant styles in definition order, so later wins.
- `LayerStyle` only allows the `transition` _shorthand_, not the longhands —
  reference duration/easing via CSS vars (`var(--chakra-durations-fast)`).

For the full token tables, recipe inventory, and defaults, read
[references/tokens.md](references/tokens.md).

## Animated / pointer-tracked values go through `style`

A style **prop** is serialized into a fresh Emotion class _and a new `<style>`
node_ per distinct value. This works for a bounded set such as tokens or series
colours. A value that changes every frame, such as a crosshair line at
`left={`${cursorPx}px`}`, creates a stylesheet rule on every pointer move.
Each insertion invalidates document style resolution and slows the page as the
user moves the pointer.

Pass per-frame geometry through the plain `style` prop instead
(`plot_crosshair_overlay.tsx`, `plot_bar_tooltip.tsx`, `cursor_tooltip.tsx`,
`waffle_component.tsx`). Keep static tokens as Chakra props on the same element
— the two sets are disjoint, and `style` wins for properties it sets. Use this
for canvas geometry too. Pixel values from a materialized scale cannot be
represented by tokens.

## Types — typegen runs in the pipeline

`chakra typegen` runs as the `gen:types` step inside `pnpm all` (before `type`),
generating strict unions for the custom tokens/recipes/textStyles. That's why
`colorPalette="brand"`, `variant="primary"`, `padding="md"`, `textStyle="label"`
are type-checked. `pnpm all` runs typegen before type-checking. Without typegen,
the build still compiles through Chakra's `string & {}` fallback, but custom
tokens and recipes lack autocomplete and typo checking.

## See it / verify

- **Living style guide:** Storybook → **Design System**
  (`apps/noemata-app/src/browser/ui/design_system.stories.tsx`) auto-renders
  tokens, text/layer/animation styles, recipe matrices, and components from the
  live `system`.
- After any styling change run `pnpm all` (it runs typegen + type + lint). For
  visual confirmation, Storybook is the source of truth.

## Anti-patterns we removed — don't reintroduce

| Instead of…                                                        | Use…                                             |
| ------------------------------------------------------------------ | ------------------------------------------------ |
| `borderRadius="50%"` / `"100%"`                                    | `borderRadius="full"`                            |
| `borderRadius="2px"`, `w="12px"`                                   | `borderRadius="xs"`, `boxSize="3"`               |
| `padding="3"`, `gap="2"`                                           | `padding="md"`, `gap="sm"`                       |
| `useColorModeValue('blue.600','blue.300')`                         | a semantic token / `colorPalette`                |
| inline `_hover={{ bg: 'bg.muted' }}` + `transition` on a clickable | `layerStyle="interactive"`                       |
| `px`/`py` on `Table.Cell` overriding the recipe                    | the table `density` variant                      |
| a bespoke focus border that differs from inputs                    | `_focusWithin` with `colorPalette.focusRing`     |
| `minH="lg"` for ~16px (resolves to `sizes.lg` = 512px!)            | `minH="1lh"` / `minH="6"` (size ≠ spacing scale) |
| `left={`${px}px`}` on something that tracks the pointer            | `style={{ left }}` (see below)                   |
