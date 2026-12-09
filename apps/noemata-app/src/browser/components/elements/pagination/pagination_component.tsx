import { HStack, IconButton, Skeleton, Text } from '@chakra-ui/react';
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementPagination } from '@noemata/frames/shared/blocks/nodes/blocks/pagination/pagination_element.ts';
import { paginationLabel } from '@noemata/frames/shared/blocks/nodes/blocks/pagination/pagination_label.ts';

export const PaginationComponent: ComponentElement<ElementPagination> = (props) => {
  const { loading, onPageChange, page, pageSize, rowCount, hasNext, total, compact } = props;

  if (loading) {
    return <Skeleton height="32px" width="160px" borderRadius="md" />;
  }

  return (
    <HStack gap={compact ? '2xs' : 'xs'}>
      <IconButton
        aria-label="Previous page"
        size="xs"
        variant="ghost"
        disabled={!onPageChange || page === 0}
        onClick={() => onPageChange?.(page - 1)}
      >
        <LuChevronLeft />
      </IconButton>
      <Text fontSize="sm" fontVariantNumeric="tabular-nums" whiteSpace="nowrap">
        {paginationLabel({ page, pageSize, rowCount, total })}
      </Text>
      <IconButton
        aria-label="Next page"
        size="xs"
        variant="ghost"
        disabled={!onPageChange || !hasNext}
        onClick={() => onPageChange?.(page + 1)}
      >
        <LuChevronRight />
      </IconButton>
    </HStack>
  );
};
