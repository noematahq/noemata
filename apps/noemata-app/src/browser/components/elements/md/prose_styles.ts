import type { SystemStyleObject } from '@chakra-ui/react';
import { LINK_STYLE, SHOW_LINK_REST_UNDERLINE } from '@noemata/ui';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { DEFAULT_MD_SIZE } from '@noemata/frames-schema/blocks/nodes/blocks/md/md_schema.ts';
import { EXTERNAL_HREF_PREFIXES } from '../link/external_href.ts';
import { SURFACE_ACCENT_VAR } from '../tinted_surface.ts';

/**
 * Paragraph line height per base size, on the 4px row grid. The ratio to the
 * font size tightens as type grows, from 2.0 at `2xs` to about 1.56 at `xl`;
 * the `lineHeights` tokens do not cover that range. Paragraphs alone carry it;
 * tighter blocks (list items, headings) keep the token that suits them at any
 * size.
 */
const PARAGRAPH_LINE_HEIGHT: Record<Size, string> = {
  '2xs': '1rem', // 16px on 8px text
  xs: '1.25rem', // 20px on 10px text
  sm: '1.25rem', // 20px on 12px text
  md: '1.5rem', // 24px on 14px text
  lg: '1.75rem', // 28px on 16px text
  xl: '1.75rem', // 28px on 18px text
  '2xl': '2.5rem', // 40px on 24px text
};

/**
 * Space between paragraphs per base size. The gap that separates two paragraphs
 * reads in proportion to the type it separates, so it steps with the size
 * rather than staying fixed — 24px between lines of 12px prose reads as a break
 * in the document, not a paragraph gap. Named steps, so the rhythm still lands
 * on the spacing scale at every size.
 *
 * Only paragraphs step. The blocks around them (headings, lists, rules) set the
 * document's larger rhythm, which holds at any size.
 */
const PARAGRAPH_MARGIN: Record<Size, string> = {
  '2xs': 'sm', // 8px
  xs: 'md', // 12px
  sm: 'lg', // 16px
  md: 'xl', // 24px
  lg: 'xl',
  xl: '2xl', // 32px
  '2xl': '2xl',
};

/**
 * Marks a subtree that renders **block output** rather than prose — a notebook
 * cell's result. Prose rules are descendant selectors (see {@link PROSE_STYLES}),
 * so without an opt-out they reach past the cell boundary and give a rendered
 * block document rhythm: a panel's `h3` title takes a heading's `xl` top margin
 * and a `@block/stat`'s label takes a paragraph's `xl` block margins, stacking
 * far more space around a block in a cell than the same block gets anywhere else.
 * A block brings its own spacing, so prose stops here.
 */
export const PROSE_ISLAND_ATTR = 'data-prose-island';

/**
 * The island opt-out, as a selector suffix. Every prose rule carries it, so it
 * also sets the specificity they all share — a rule meant to override one has
 * to repeat it.
 */
const ISLAND_GUARD = `:not([${PROSE_ISLAND_ATTR}] *)`;

/**
 * `tags` (comma-separated) as prose descendants, skipping anything inside a
 * {@link PROSE_ISLAND_ATTR} subtree.
 */
function prose(tags: string): string {
  return tags
    .split(',')
    .map((tag) => `& ${tag.trim()}${ISLAND_GUARD}`)
    .join(', ');
}

/**
 * Lucide's `external-link` glyph as a mask image. Prose links draw it with
 * `::after`, because Markdown renders plain anchors with no icon element.
 */
const EXTERNAL_LINK_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
)}")`;

/** The `::after` of prose links to external URLs. */
const EXTERNAL_PROSE_LINK_ICON = EXTERNAL_HREF_PREFIXES.map(
  (prefix) => `& a[href^="${prefix}"]${ISLAND_GUARD}::after`,
).join(', ');

/** The per-element prose rules, keyed by island-excluding selector. */
function createProseRules(size: Size): Record<string, SystemStyleObject> {
  return {
    // Headings use the UI heading font. Their spacing separates sections while
    // keeping each heading close to its content. `2xl` is the scale ceiling,
    // so h1 and h2 share it and use size for the remaining hierarchy.
    [prose('h1, h2, h3, h4, h5, h6')]: {
      fontFamily: 'heading',
    },
    [prose('h1')]: {
      fontSize: '1.7em',
      fontWeight: 'bold',
      lineHeight: 'shorter',
      marginTop: '2xl',
      marginBottom: 'lg',
    },
    [prose('h2')]: {
      fontSize: '1.45em',
      fontWeight: 'bold',
      lineHeight: 'shorter',
      marginTop: '2xl',
      marginBottom: 'lg',
    },
    [prose('h3')]: {
      fontSize: '1.3em',
      fontWeight: 'bold',
      lineHeight: 'short',
      marginTop: 'xl',
      marginBottom: 'lg',
    },
    [prose('h4')]: { fontSize: '1.15em', fontWeight: 'bold', marginTop: 'xl', marginBottom: 'md' },
    [prose('h5')]: { fontSize: '1em', fontWeight: 'bold', marginTop: 'lg', marginBottom: 'md' },
    [prose('h6')]: {
      fontSize: '0.85em',
      fontWeight: 'bold',
      textTransform: 'uppercase',
      letterSpacing: 'wide',
      color: 'fg.muted',
      marginTop: 'lg',
      marginBottom: 'md',
    },

    [prose('p')]: {
      marginBlock: PARAGRAPH_MARGIN[size],
      lineHeight: PARAGRAPH_LINE_HEIGHT[size],
    },

    [prose('ul, ol')]: { paddingInlineStart: 'xl', marginBlock: 'md' },
    [prose('ul')]: { listStyleType: 'disc' },
    [prose('ol')]: { listStyleType: 'decimal' },
    [prose('li')]: { marginBlock: 'xs' },
    // TipTap wraps list-item text in <p>; Markdown sometimes doesn't. Zero the
    // inner margin so both render list items at the same rhythm.
    [prose('li > p')]: { marginBlock: 0 },

    [prose('blockquote')]: {
      borderInlineStartWidth: '2px',
      borderColor: 'border',
      paddingInlineStart: 'md',
      marginBlock: 'lg',
      color: 'fg.muted',
    },

    [prose('a')]: {
      ...LINK_STYLE,
      ...SHOW_LINK_REST_UNDERLINE,
      textDecoration: 'none',
      transitionProperty: 'box-shadow',
      transitionDuration: 'moderate',
    },
    // The external-link icon after an external link's text, above the link's
    // underline. An inline box 1em tall leaves the line height unchanged.
    [EXTERNAL_PROSE_LINK_ICON]: {
      content: '""',
      display: 'inline-block',
      width: '1em',
      height: '1em',
      marginInlineStart: '0.25em',
      verticalAlign: '-0.125em',
      bgColor: 'currentColor',
      maskImage: EXTERNAL_LINK_MASK,
      maskSize: '100% 100%',
    },
    [prose('strong')]: { fontWeight: 'bold' },
    [prose('em')]: { fontStyle: 'italic' },
    [prose('del')]: { textDecoration: 'line-through' },
    // Draw the rule as a shadow without changing the element's dimensions.
    [prose('hr')]: {
      marginBlock: 'xl',
      height: 0,
      borderWidth: 0,
      boxShadow: '0 1px 0 0 {colors.border}',
    },

    // Code reads at the prose size, not a notch below it: a `code` span is part
    // of the sentence it sits in, and shrinking it makes identifiers harder to
    // read than the words around them. The tint and inline padding carry the
    // distinction instead. On a tinted surface, code uses the surface accent
    // color (SURFACE_ACCENT_VAR) instead of the neutral fills.
    [prose('code')]: {
      fontFamily: 'mono',
      fontSize: '1em',
      bg: `var(${SURFACE_ACCENT_VAR}, {colors.bg.muted})`,
      borderRadius: 'xs',
      paddingInline: 'xs',
      paddingBlock: 'xs',
    },
    [prose('pre')]: {
      fontFamily: 'mono',
      bg: `var(${SURFACE_ACCENT_VAR}, {colors.bg.subtle})`,
      borderRadius: 'sm',
      padding: 'md',
      marginBlock: 'md',
      overflowX: 'auto',
      fontSize: '1em',
    },
    [prose('pre code')]: { bg: 'transparent', padding: 0, fontSize: 'inherit' },

    [prose('table')]: {
      width: 'auto',
      borderCollapse: 'collapse',
      marginBlock: 'lg',
      fontSize: '1em',
      display: 'block',
      overflowX: 'auto',
    },
    [prose('th, td')]: {
      boxShadow: 'inset 0 0 0 1px {colors.border}',
      paddingInline: 'sm',
      paddingBlock: 'xs',
      textAlign: 'start',
    },
    [prose('th')]: { fontWeight: 'bold', bg: 'bg.subtle' },
    // TipTap wraps cell content in <p>; zero its margin so cells stay single-line.
    [prose('th > p, td > p')]: { marginBlock: 0 },
  };
}

/**
 * Builds the Markdown prose styles for a base text size. Everything that should
 * track the base — headings, inline code, code blocks — is expressed in `em`, so
 * one size moves the whole type scale together.
 *
 * Vertical rhythm stays on the named spacing scale. The gaps that set the
 * document's structure (around headings, lists, rules) read the same at every
 * size; only the paragraph gap steps with the type
 * ({@link PARAGRAPH_MARGIN}), since it separates the prose rather than
 * structuring it.
 */
function createProseStyles(size: Size): SystemStyleObject {
  return {
    fontFamily: 'prose',
    fontSize: size,
    lineHeight: 'tall',
    // Inherit the text color so prose on a tinted surface takes the surface's
    // text color.
    color: 'inherit',
    wordBreak: 'break-word',
    ...createProseRules(size),
    // Blocks rendered inside prose use the UI body font.
    [`& [${PROSE_ISLAND_ATTR}]`]: {
      fontFamily: 'body',
    },
    // The per-element rules carry a `:not([data-prose-island] *)` guard, which
    // outweighs a bare `& > :first-child` — so the edge reset repeats the guard
    // to match their specificity and actually win. Without it a leading
    // paragraph keeps its top margin and the prose sits low in whatever
    // aligns to it (the session avatar, a stat's label).
    [`& > :first-child${ISLAND_GUARD}, & .ProseMirror > :first-child${ISLAND_GUARD}`]: {
      marginTop: 0,
    },
    [`& > :last-child${ISLAND_GUARD}, & .ProseMirror > :last-child${ISLAND_GUARD}`]: {
      marginBottom: 0,
    },
  };
}

/**
 * The single source of truth for Markdown prose styling across the app, one
 * entry per authored `@block/md` `size`. The `Markdown` component (agent session
 * messages) and every `@element/md` — a page's prose, a notebook's read-only
 * view, the TipTap editor — render from this table, so prose has identical
 * weight, padding, and margin everywhere and differs only where an author asked
 * for a different base size.
 *
 * Selectors are descendant tag selectors so they reach the prose elements
 * regardless of each renderer's wrapper nesting; the one place nesting differs
 * (the first/last block's outer margin) is reset for both the direct-child
 * (plain Markdown) and `.ProseMirror`-child (TipTap editor) cases. Reaching that
 * far means they would also style rendered block output nested in prose, so each
 * one stops at a {@link PROSE_ISLAND_ATTR} boundary.
 *
 * Token-based throughout (see the chakra-design-system skill) — the only
 * literals are the `em`-relative sizes that intentionally scale with the
 * surrounding text.
 */
export const PROSE_STYLES: Record<Size, SystemStyleObject> = {
  '2xs': createProseStyles('2xs'),
  xs: createProseStyles('xs'),
  sm: createProseStyles('sm'),
  md: createProseStyles('md'),
  lg: createProseStyles('lg'),
  xl: createProseStyles('xl'),
  '2xl': createProseStyles('2xl'),
};

/** Prose styles at the default size, for hosts that render Markdown of their own. */
export const proseStyles = PROSE_STYLES[DEFAULT_MD_SIZE];
