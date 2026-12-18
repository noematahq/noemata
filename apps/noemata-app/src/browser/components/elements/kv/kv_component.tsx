import { useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Flex, Grid, Separator, Stack, Text } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import { kvValueKey } from '@noemata/frames/shared/blocks/nodes/blocks/kv/kv_value_key.ts';
import type {
  ElementKV,
  ElementKVColumn,
} from '@noemata/frames/shared/blocks/nodes/blocks/kv/kv_element.ts';
import type { KVVariant } from '@noemata/frames-schema/blocks/nodes/blocks/kv/kv_schema.ts';
import { AccordionComponent } from '../accordion/accordion_component.tsx';
import { PROGRESS_COLUMNS, trackChildStyles } from '../util/track_children.ts';
import { outlineRule } from '../../../ui/rule.ts';
import { OverflowTooltip } from '../../../ui/overflow_tooltip.tsx';
import { SingleLineContext } from '../single_line_context.tsx';

/**
 * Dotted rule along the bottom edge of a row.
 */
const DOTTED_RULE = {
  backgroundImage: 'linear-gradient(to right, {colors.border.emphasized} 50%, transparent 0)',
  backgroundSize: '2px 1px',
  backgroundPosition: 'bottom',
  backgroundRepeat: 'repeat-x',
} as const;

/**
 * A row's label on one line. A long label truncates, and hovering it shows the
 * full label in a tooltip.
 */
function KVLabel({ label, marginEnd }: { label: string; marginEnd?: 'sm' }) {
  return (
    <OverflowTooltip>
      <Text color="fg.muted" minW="0" marginEnd={marginEnd} truncate>
        {label}
      </Text>
    </OverflowTooltip>
  );
}

function KVContainer({ variant, children }: { variant: KVVariant; children: ReactNode }) {
  const outlined = variant === 'outline';
  return (
    <Box
      fontSize="sm"
      width="full"
      minW="0"
      {...(outlined ? outlineRule('border.emphasized') : {})}
      padding={outlined ? 'md' : undefined}
    >
      {children}
    </Box>
  );
}

/**
 * A right-aligned record with dotted rules between label/value rows. A block
 * value's cell is a flex row as wide as the cell allows: a content-sized block
 * stays at the end, and a width-filling one (`@block/progress`) fills the cell.
 * A value cell can use up to two thirds of the row. The label truncates when
 * the value and label do not fit together.
 */
function ColumnGrid({ columns, values }: { columns: ElementKVColumn[]; values: ReactNode[] }) {
  return (
    <Stack gap="sm">
      {columns.map((column, columnIdx) => (
        <Flex
          key={columnIdx}
          align="baseline"
          gap="sm"
          minW="0"
          paddingBottom={columnIdx < columns.length - 1 ? 'sm' : undefined}
          css={columnIdx < columns.length - 1 ? DOTTED_RULE : undefined}
        >
          {column.label !== null && <KVLabel label={column.label} />}
          {!column.block && <Box flex="1" />}
          <OverflowTooltip>
            <Box
              minW="0"
              maxW="2/3"
              flexShrink={0}
              overflow="hidden"
              textOverflow="ellipsis"
              whiteSpace="nowrap"
              textAlign="end"
              {...(column.block && {
                flex: '1 0 auto',
                marginStart: 'auto',
                display: 'flex',
                justifyContent: 'flex-end',
                alignSelf: 'center',
              })}
              color={column.empty ? 'fg.subtle' : undefined}
              data-empty={column.empty || undefined}
            >
              <SingleLineContext.Provider value={true}>
                {values[columnIdx]}
              </SingleLineContext.Provider>
            </Box>
          </OverflowTooltip>
        </Flex>
      ))}
    </Stack>
  );
}

/**
 * Column layout for sections containing progress blocks.
 */
function TrackedColumnGrid({
  columns,
  values,
}: {
  columns: ElementKVColumn[];
  values: ReactNode[];
}) {
  return (
    <Grid templateColumns={`minmax(0, max-content) ${PROGRESS_COLUMNS}`} rowGap="sm" minW="0">
      {columns.map((column, columnIdx) => {
        const last = columnIdx === columns.length - 1;
        return (
          <Grid
            key={columnIdx}
            gridColumn="1 / -1"
            templateColumns="subgrid"
            alignItems="center"
            minW="0"
            paddingBottom={last ? undefined : 'sm'}
            css={last ? trackChildStyles(2) : { ...DOTTED_RULE, ...trackChildStyles(2) }}
          >
            {column.label !== null && <KVLabel label={column.label} marginEnd="sm" />}
            {column.tracks > 1 ? (
              values[columnIdx]
            ) : (
              <OverflowTooltip>
                <Box
                  gridColumn="2 / -1"
                  minW="0"
                  justifySelf="end"
                  maxW="full"
                  overflow="hidden"
                  textOverflow="ellipsis"
                  whiteSpace="nowrap"
                  textAlign="end"
                  color={column.empty ? 'fg.subtle' : undefined}
                  data-empty={column.empty || undefined}
                >
                  <SingleLineContext.Provider value={true}>
                    {values[columnIdx]}
                  </SingleLineContext.Provider>
                </Box>
              </OverflowTooltip>
            )}
          </Grid>
        );
      })}
    </Grid>
  );
}

/**
 * The `row`-direction layout for one section's columns: pairs flow
 * horizontally as pairs separated by vertical rules. The strip may wrap
 * between pairs, while each label and value stays on one line. Block values
 * align to the center of their label row.
 */
function RowFlow({ columns, values }: { columns: ElementKVColumn[]; values: ReactNode[] }) {
  return (
    <Flex gap="md" align="center" minW="0" flexWrap="wrap">
      {columns.map((column, columnIdx) => (
        <Flex key={columnIdx} align="center" gap="md" minW="0" maxW="full" flexShrink={0}>
          {columnIdx > 0 && <Separator orientation="vertical" height="4" flexShrink={0} />}
          <Flex align="baseline" gap="sm" minW="0" maxW="full" flexShrink={1} fontSize="sm">
            {column.label !== null && <KVLabel label={column.label} />}
            <OverflowTooltip>
              <Box
                minW="0"
                overflow="hidden"
                textOverflow="ellipsis"
                whiteSpace="nowrap"
                // Center block values vertically within their row.
                {...(column.block && { display: 'flex', alignSelf: 'center' })}
                color={column.empty ? 'fg.subtle' : undefined}
                data-empty={column.empty || undefined}
              >
                <SingleLineContext.Provider value={true}>
                  {values[columnIdx]}
                </SingleLineContext.Provider>
              </Box>
            </OverflowTooltip>
          </Flex>
        </Flex>
      ))}
    </Flex>
  );
}

/**
 * `@element/kv` — a label/value record viewer. In `column` direction each
 * section is a right-aligned record with dotted rules between label/value rows.
 * In `row` direction each section is a horizontal strip whose pairs are
 * divided by vertical rules ({@link RowFlow}). The strip wraps between complete
 * pairs. Long labels and values truncate instead of wrapping within a pair,
 * and hovering truncated text shows its full content. Empty scalar values use
 * a subdued em-dash placeholder in either direction. The `outline`
 * variant adds a square border and padding around the complete record.
 *
 * A record whose sections are all titled renders through the house
 * {@link AccordionComponent} — each section a collapsible panel, open initially
 * and toggled independently — so the disclosure chrome, styling, and a11y are
 * shared with `@element/accordion` rather than re-implemented. If any section is
 * untitled (the flat ungrouped form, or a mixed record), sections render plain
 * and non-collapsible: a titled one keeps a static header, an untitled run is
 * just its grid. When there are no sections (an empty `from` record) the shared
 * empty state shows in place of the grid.
 *
 * Value nodes arrive in `children.values`, keyed by `kvValueKey` over column
 * order across all sections; each section reads its own run at an offset
 * computed from the full layout, so a collapsed section never shifts a later
 * one's values.
 */
export const KvComponent: ComponentElement<ElementKV> = ({
  sections,
  accordion,
  direction,
  variant,
  children,
}) => {
  // Every section starts open; keyed by index. State lives here because
  // `AccordionComponent` is controlled. (Only titled sections become accordion
  // items, so the extra keys for any untitled section are simply unused.)
  const [open, setOpen] = useState<string[]>(() => sections.map((_, index) => String(index)));
  const values = children?.values ?? {};
  if (children?.empty) {
    // The default floor `BlockEmptyState` used to impose, now that the element
    // itself imposes none.
    return (
      <KVContainer variant={variant}>
        <Box minHeight="16">{children.empty}</Box>
      </KVContainer>
    );
  }

  const sectionOffsets = sections.map((_, index) =>
    sections.slice(0, index).reduce((total, section) => total + section.columns.length, 0),
  );
  const grid = (index: number): ReactNode => {
    const { columns } = sections[index];
    const Layout =
      direction === 'row'
        ? RowFlow
        : columns.some((column) => column.tracks > 1)
          ? TrackedColumnGrid
          : ColumnGrid;
    const offset = sectionOffsets[index];
    return (
      <Layout
        columns={columns}
        values={columns.map((_, column) => values[kvValueKey(offset + column)])}
      />
    );
  };

  const titles = children?.titles ?? {};
  if (accordion) {
    // `children` is the accordion element's keyed slot map, not JSX
    // children, so it's spread in rather than nested.
    const accordionProps = {
      multiple: true,
      value: open,
      setValue: setOpen,
      items: sections.map((_, index) => ({ key: String(index) })),
      children: Object.fromEntries(
        sections.map((_, index) => [String(index), { title: titles[index], body: grid(index) }]),
      ),
    };
    return (
      <KVContainer variant={variant}>
        <AccordionComponent {...accordionProps} />
      </KVContainer>
    );
  }

  return (
    <KVContainer variant={variant}>
      <Stack gap="xl">
        {sections.map((_, index) => (
          <Stack gap="sm" key={index} minW="0">
            {titles[index]}
            {grid(index)}
          </Stack>
        ))}
      </Stack>
    </KVContainer>
  );
};
