import { defineSlotRecipe } from '@chakra-ui/react';
import { tableAnatomy } from '@chakra-ui/react/anatomy';

/**
 * Note: no `striped` variant is defined here on purpose. Chakra's built-in
 * table recipe already stripes odd rows (`bg.muted`) when `striped` is set;
 * overriding it locally only ever served to cancel that, so it's left to the
 * default. Tables are unstriped unless a caller opts in with `striped`.
 */
export const tableRecipe = defineSlotRecipe({
  className: 'chakra-table',
  slots: tableAnatomy.keys(),
  base: {
    root: {
      fontVariantNumeric: 'lining-nums tabular-nums',
      borderCollapse: 'collapse',
      width: 'full',
      textAlign: 'start',
      verticalAlign: 'top',
      borderWidth: 0,
    },
    row: {
      _selected: {
        bg: 'colorPalette.subtle',
      },
    },
    cell: {
      textAlign: 'start',
      alignItems: 'center',
      borderWidth: 0,
    },
    columnHeader: {
      fontWeight: 'semibold',
      textAlign: 'start',
      color: 'fg',
      borderWidth: 0,
      fontSize: 'xs',
    },
    caption: {
      fontWeight: 'medium',
      textStyle: 'xs',
    },
    footer: {
      fontWeight: 'medium',
    },
  },
  variants: {
    interactive: {
      true: {
        body: {
          '& tr': {
            _hover: {
              bg: 'colorPalette.subtle',
            },
          },
        },
      },
    },
    stickyHeader: {
      true: {
        header: {
          '& :where(tr)': {
            top: 'var(--table-sticky-offset, 0)',
            position: 'sticky',
            zIndex: 1,
          },
        },
      },
    },
    showColumnBorder: {
      true: {
        columnHeader: {
          '&:not(:last-of-type)': {
            borderInlineEndWidth: '1px',
          },
        },
        cell: {
          '&:not(:last-of-type)': {
            borderInlineEndWidth: '1px',
          },
        },
      },
    },
    variant: {
      line: {
        columnHeader: {
          borderWidth: 0,
        },
        cell: {
          borderWidth: 0,
        },
        row: {
          bg: 'transparent',
        },
      },
      outline: {
        root: {
          boxShadow: 'none',
          borderWidth: 0,
        },
        columnHeader: {
          borderWidth: 0,
          borderBottomWidth: 0,
        },
        header: {
          bg: 'transparent',
        },
        row: {
          borderWidth: 0,
          borderBottomWidth: 0,
          '&:not(:last-of-type)': {
            borderBottomWidth: 0,
          },
          // Use an inset shadow so the row rule does not change row height.
          boxShadow: 'inset 0 -1px 0 0 {colors.border}',
        },
        footer: {
          borderWidth: 0,
          borderTopWidth: 0,
        },
      },
    },
    size: {
      sm: {
        root: {
          textStyle: 'sm',
        },
        columnHeader: {
          px: 'sm',
          py: 'sm',
        },
        cell: {
          px: 'sm',
          py: 'sm',
        },
      },
      md: {
        root: {
          textStyle: 'sm',
        },
        columnHeader: {
          px: 'md',
          py: 'md',
        },
        cell: {
          px: 'md',
          py: 'md',
        },
      },
      lg: {
        root: {
          textStyle: 'md',
        },
        columnHeader: {
          px: 'lg',
          py: 'md',
        },
        cell: {
          px: 'lg',
          py: 'md',
        },
      },
    },
    /**
     * Visual density owns the cell/column-header geometry. Orthogonal to
     * `size`, which sets only the text scale; declared after `size` so it wins.
     *
     * `comfortable` / `condensed` (the data-table densities) drop vertical
     * padding, center their content, and clip to a single line (`nowrap` +
     * `overflow: hidden`), so every row has the height the table element gives
     * it (48px / 32px over a 36px / 24px header, set as `min-height` on the
     * row). `compact` keeps the original padding-driven sizing.
     *
     * The data-table densities expose horizontal cell padding as
     * `--table-cell-padding-x` on the root for use in the table's grid widths.
     */
    density: {
      comfortable: {
        root: { '--table-cell-padding-x': '{spacing.md}' },
        columnHeader: {
          px: 'var(--table-cell-padding-x)',
          py: 'none',
          verticalAlign: 'middle',
          whiteSpace: 'nowrap',
        },
        cell: {
          px: 'var(--table-cell-padding-x)',
          py: 'none',
          verticalAlign: 'middle',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
      },
      compact: {
        columnHeader: { px: 'md', py: 'sm' },
        cell: { px: 'md', py: 'sm' },
      },
      condensed: {
        root: { '--table-cell-padding-x': '{spacing.sm}' },
        columnHeader: {
          px: 'var(--table-cell-padding-x)',
          py: 'none',
          verticalAlign: 'middle',
          whiteSpace: 'nowrap',
        },
        cell: {
          px: 'var(--table-cell-padding-x)',
          py: 'none',
          verticalAlign: 'middle',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
      },
    },
  },
  defaultVariants: {
    variant: 'outline',
    size: 'md',
    interactive: true,
    density: 'compact',
  },
});
