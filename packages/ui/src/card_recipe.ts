import { defineSlotRecipe } from '@chakra-ui/react';
import { cardAnatomy } from '@chakra-ui/react/anatomy';

export const cardRecipe = defineSlotRecipe({
  className: 'chakra-card',
  slots: cardAnatomy.keys(),
  base: {
    root: {
      display: 'flex',
      flexDirection: 'column',
      position: 'relative',
      minWidth: '0',
      wordWrap: 'break-word',
      borderRadius: 'none',
      color: 'fg',
      textAlign: 'start',
    },
    title: {
      fontWeight: 'semibold',
      paddingInline: 'var(--card-padding)',
      paddingTop: 'var(--card-padding)',
    },
    description: {
      color: 'fg.muted',
      fontSize: 'xs',
      paddingInline: 'var(--card-padding)',
    },
    header: {
      padding: 0,
      display: 'flex',
      flexDirection: 'column',
      gap: 'xs',
    },
    body: {
      padding: 'var(--card-padding)',
      flex: '1',
      display: 'flex',
      flexDirection: 'column',
    },
    footer: {
      display: 'flex',
      alignItems: 'center',
      gap: 'sm',
      paddingInline: 'var(--card-padding)',
      paddingBottom: 'var(--card-padding)',
    },
  },
  variants: {
    size: {
      sm: {
        root: { '--card-padding': 'spacing.md' },
        title: { textStyle: 'sm' },
      },
      md: {
        root: { '--card-padding': 'spacing.lg' },
        title: { textStyle: 'md' },
      },
      lg: {
        root: { '--card-padding': 'spacing.xl' },
        title: { textStyle: 'lg' },
      },
    },
    // `--surface` names the background a variant paints, for descendants that must
    // match it (a sticky table header); a variant that paints none leaves the
    // ambient one.
    variant: {
      elevated: {
        root: {
          bg: 'bg.panel',
          '--surface': '{colors.bg.panel}',
          boxShadow: 'md',
        },
      },
      outline: {
        root: {
          bg: 'bg.panel',
          '--surface': '{colors.bg.panel}',
          // The outline does not change the card's dimensions or inset its children.
          borderWidth: 0,
          outlineWidth: '1px',
          outlineStyle: 'solid',
          outlineColor: 'border',
          outlineOffset: '-1px',
        },
      },
      subtle: {
        root: {
          bg: 'bg.muted',
          '--surface': '{colors.bg.muted}',
        },
      },
      // No surface chrome (background/border/shadow) — for cards nested on an
      // already-elevated surface, e.g. a viz panel inside a drawer body or
      // inside another panel.
      plain: {
        root: {},
      },
    },
  },
  defaultVariants: {
    variant: 'outline',
    size: 'md',
  },
});
