import { defineTextStyles } from '@chakra-ui/react';

/**
 * Semantic typography roles layered on top of Chakra's size text styles
 * (`xs`/`sm`/`md`/…). These bundle the size + weight + color combinations
 * that were previously repeated inline across the app so a label or caption
 * looks the same everywhere and can be retuned in one place.
 */
export const textStyles = defineTextStyles({
  label: {
    description: 'Field labels, column/section headers, small emphasis.',
    value: {
      fontSize: 'xs',
      fontWeight: 'medium',
      lineHeight: 'short',
    },
  },
  caption: {
    description: 'Secondary / metadata text shown beside primary content.',
    value: {
      fontSize: 'xs',
      lineHeight: 'short',
      color: 'fg.muted',
    },
  },
  captionUppercase: {
    description: 'A caption set in small caps — eyebrow labels above a value or a section.',
    value: {
      fontSize: 'xs',
      lineHeight: 'short',
      color: 'fg.muted',
      textTransform: 'uppercase',
      letterSpacing: 'wider',
    },
  },
  code: {
    description:
      'Mono input/overlay surfaces with fixed metrics. The pinned line-height keeps a ' +
      'transparent textarea aligned over a highlighted mirror (see search input).',
    value: {
      fontFamily: 'mono',
      fontSize: 'md',
      lineHeight: '1.5rem',
    },
  },
});
