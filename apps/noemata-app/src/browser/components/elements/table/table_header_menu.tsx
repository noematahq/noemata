import { Icon, Menu } from '@chakra-ui/react';
import type { IconType } from 'react-icons';
import { LuArrowLeft, LuArrowRight, LuEyeOff } from 'react-icons/lu';
import type { ElementTableColumns } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import { canHideDisplayed, hideDisplayed, moveDisplayed } from './table_columns.ts';
import { AnchoredMenu } from './table_menus.tsx';

/** The open header menu: which header, anchored at its trigger's rect. */
export interface HeaderMenuState {
  colIdx: number;
  rect: DOMRect;
}

interface HeaderMenuProps {
  state: HeaderMenuState | null;
  columns: ElementTableColumns;
  onClose: () => void;
}

interface HeaderMenuItem {
  value: string;
  icon: IconType;
  label: string;
  disabled: boolean;
  apply: () => string[];
}

/** The table's header quick menu: hide this column, or move it one step. */
export function HeaderMenu({ state, columns, onClose }: HeaderMenuProps) {
  const colIdx = state?.colIdx ?? 0;
  const last = columns.displayed.length - 1;
  const items: HeaderMenuItem[] = [
    {
      value: 'hide',
      icon: LuEyeOff,
      label: 'Hide column',
      disabled: !canHideDisplayed(columns),
      apply: () => hideDisplayed(columns, colIdx),
    },
    {
      value: 'left',
      icon: LuArrowLeft,
      label: 'Move left',
      disabled: colIdx === 0,
      apply: () => moveDisplayed(columns, colIdx, colIdx - 1),
    },
    {
      value: 'right',
      icon: LuArrowRight,
      label: 'Move right',
      disabled: colIdx >= last,
      apply: () => moveDisplayed(columns, colIdx, colIdx + 1),
    },
  ];
  return (
    <AnchoredMenu
      anchor={state?.rect ?? null}
      onClose={onClose}
      onSelect={(value) => {
        const item = items.find((candidate) => candidate.value === value);
        if (item !== undefined) {
          columns.onChange(item.apply());
        }
      }}
    >
      {items.map(({ value, icon: ItemIcon, label, disabled }) => (
        <Menu.Item key={value} value={value} disabled={disabled}>
          <Icon size="xs">
            <ItemIcon />
          </Icon>
          {label}
        </Menu.Item>
      ))}
    </AnchoredMenu>
  );
}
