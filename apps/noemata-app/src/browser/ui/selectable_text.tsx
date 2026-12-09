import { Text, type TextProps } from '@chakra-ui/react';

/**
 * Text inside a clickable row or button that the pointer can select. A click
 * that ends a selection inside the text does not reach the row.
 */
export function SelectableText(props: TextProps) {
  return (
    <Text
      as="span"
      userSelect="text"
      cursor="text"
      // Above a row's stretched hit area, which would otherwise take the pointer.
      position="relative"
      zIndex="1"
      onClick={(event) => {
        const selection = window.getSelection();
        if (
          selection !== null &&
          !selection.isCollapsed &&
          event.currentTarget.contains(selection.anchorNode)
        ) {
          event.stopPropagation();
        }
      }}
      {...props}
    />
  );
}
