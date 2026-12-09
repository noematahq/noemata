import { Button } from '@chakra-ui/react';
import { useState } from 'react';
import { LuColumns3 } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementColumnSelector } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import { ColumnsMenu } from './table_columns_menu.tsx';

/**
 * The column selector: a button that opens the columns menu and shows how
 * many columns are hidden. Always present wherever the table reducer places
 * it (a panel header, or the table's own header row), so hiding a column never
 * shifts the body.
 */
export const ColumnSelectorComponent: ComponentElement<ElementColumnSelector> = (columns) => {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const hidden = columns.available.length - columns.displayed.length;
  return (
    <>
      <Button
        aria-label={hidden > 0 ? `Choose columns, ${hidden} hidden` : 'Choose columns'}
        size="2xs"
        variant="ghost"
        onClick={(event) => {
          // The menu mounts during this click; without this the same click
          // reaches its outside-click listener as it bubbles and closes it.
          event.stopPropagation();
          setAnchor(event.currentTarget.getBoundingClientRect());
        }}
      >
        <LuColumns3 />
        {hidden > 0 ? hidden : null}
      </Button>
      <ColumnsMenu anchor={anchor} columns={columns} onClose={() => setAnchor(null)} />
    </>
  );
};
