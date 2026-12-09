import { chakra, HStack, Icon } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuChevronRight } from 'react-icons/lu';
import { edgeRule } from '../../ui/rule.ts';
import { treeIndent } from '../../components/file_change_list/tree_indent.ts';

/**
 * A row of the publish page's tree that opens and closes: a frame, a group,
 * or a changed object. The header toggles the row, and `leading` does not.
 */
export function PublishTreeRow({
  depth,
  leading,
  expanded,
  onToggle,
  children,
}: {
  depth: number;
  /** A control before the header, such as a checkbox, or `null` for an empty slot of the same width. */
  leading: ReactNode;
  /** Whether the row is open. */
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <HStack
      position="relative"
      gap="md"
      paddingY="xs"
      paddingX="md"
      minH="8"
      layerStyle="interactive"
      {...edgeRule('bottom', 'border')}
    >
      <HStack position="relative" zIndex="1" flexShrink={0} boxSize="4">
        {leading}
      </HStack>
      <chakra.button
        type="button"
        display="flex"
        alignItems="center"
        flex="1"
        minW="0"
        marginStart={treeIndent(depth, 'md')}
        gap="md"
        textAlign="start"
        cursor="pointer"
        aria-expanded={expanded}
        onClick={onToggle}
        // Stretch the hit area over the row; `leading` sits above it.
        _after={{ content: '""', position: 'absolute', inset: '0' }}
      >
        <Icon boxSize="4" flexShrink={0} rotate={expanded ? '90deg' : undefined} color="fg.muted">
          <LuChevronRight />
        </Icon>
        {children}
      </chakra.button>
    </HStack>
  );
}
