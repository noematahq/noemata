import { Icon, Menu } from '@chakra-ui/react';
import { LuBan, LuCopy, LuFilter } from 'react-icons/lu';
import type { CellFilterAction } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import type { CellFilterMenuState } from './table_cell_filter.ts';
import { AnchoredMenu } from './table_menus.tsx';

/** Copyable text for a raw cell value. */
function copyText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

interface CellFilterMenuProps {
  state: CellFilterMenuState | null;
  pending?: boolean;
  available: boolean;
  onClose: () => void;
  /** Absent when the table has no filterable columns — then only "Copy value" shows. */
  onApplyFilter?: (action: CellFilterAction) => void;
}

/**
 * The table's cell quick menu. Filter / exclude apply the cell's pre-resolved
 * actions — the reducer has already decided each one's scope (a frame-wide
 * FilterContext pill, or a table-local predicate). Copy writes the raw value to
 * the clipboard.
 */
export function CellFilterMenu({
  state,
  onClose,
  onApplyFilter,
  pending,
  available,
}: CellFilterMenuProps) {
  const target = state?.target;
  return (
    <AnchoredMenu
      anchor={state?.rect ?? null}
      onClose={onClose}
      onSelect={(value) => {
        if (target === undefined) {
          return;
        }
        if (value === 'copy') {
          void navigator.clipboard?.writeText(copyText(target.value));
        } else if (value === 'filter' && !pending && available) {
          onApplyFilter?.(target.filter);
        } else if (value === 'exclude' && !pending && available) {
          onApplyFilter?.(target.exclude);
        }
      }}
    >
      {pending && (
        <Menu.Item value="loading-filters" disabled>
          Loading filters…
        </Menu.Item>
      )}
      {onApplyFilter && target && available && !pending && (
        <>
          <Menu.Item value="filter">
            <Icon size="xs">
              <LuFilter />
            </Icon>
            {target.filter.active ? 'Remove filter' : 'Filter to this value'}
          </Menu.Item>
          <Menu.Item value="exclude">
            <Icon size="xs">
              <LuBan />
            </Icon>
            {target.exclude.active ? 'Remove exclusion' : 'Exclude this value'}
          </Menu.Item>
        </>
      )}
      <Menu.Item value="copy">
        <Icon size="xs">
          <LuCopy />
        </Icon>
        Copy value
      </Menu.Item>
    </AnchoredMenu>
  );
}
