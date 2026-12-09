import { Icon, Menu } from '@chakra-ui/react';
import { LuRotateCcw } from 'react-icons/lu';
import type { ElementTableColumns } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import { canHideDisplayed, toggleDisplayed } from './table_columns.ts';
import { AnchoredMenu } from './table_menus.tsx';

const RESET_VALUE = '__reset';

interface ColumnsMenuProps {
  /** Where the menu anchors; `null` keeps it closed. */
  anchor: DOMRect | null;
  columns: ElementTableColumns;
  onClose: () => void;
}

/**
 * The columns menu: one checkbox per column in authored order, plus a reset
 * to the authored columns. It stays open across toggles, so several columns
 * can be changed in one visit.
 */
export function ColumnsMenu({ anchor, columns, onClose }: ColumnsMenuProps) {
  const displayed = new Set(columns.displayed.map((column) => column.id));
  const canHide = canHideDisplayed(columns);
  return (
    <AnchoredMenu
      anchor={anchor}
      onClose={onClose}
      closeOnSelect={false}
      onSelect={(value) =>
        columns.onChange(value === RESET_VALUE ? undefined : toggleDisplayed(columns, value))
      }
    >
      {columns.available.map((column) => {
        const checked = displayed.has(column.id);
        return (
          <Menu.CheckboxItem
            key={column.id}
            value={column.id}
            checked={checked}
            disabled={checked && !canHide}
          >
            {column.title}
            <Menu.ItemIndicator />
          </Menu.CheckboxItem>
        );
      })}
      <Menu.Separator />
      <Menu.Item value={RESET_VALUE}>
        <Icon size="xs">
          <LuRotateCcw />
        </Icon>
        Reset columns
      </Menu.Item>
    </AnchoredMenu>
  );
}
