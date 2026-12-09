import { Badge, Button } from '@chakra-ui/react';
import { LuCheck, LuUpload } from 'react-icons/lu';
import { Tooltip } from '../../ui/tooltip.tsx';

/**
 * Opens the publish page. The ghost button shows the pending change and
 * conflict count in a badge with the `primary` fill. When the count is zero,
 * the button shows a check icon and "Up to date" without a badge.
 */
export function PublishButton({
  count,
  conflicts,
  onClick,
}: {
  /** The draft's changes and conflicts together. */
  count: number;
  /** The draft's conflicts, which colour the badge as a warning. */
  conflicts: number;
  onClick: () => void;
}) {
  const label =
    count === 0
      ? 'Nothing to publish'
      : `${count} unpublished ${count === 1 ? 'change' : 'changes'}${conflicts > 0 ? `, ${conflicts} in conflict` : ''}`;
  return (
    <Tooltip content={label} openDelay={200} showArrow>
      <Button
        variant="ghost"
        layerStyle="barButton"
        // A 12px glyph, one step below the `sm` button's 14px icon, and one
        // spacing step more between it and the label than the recipe's `xs`.
        css={{ '& svg': { boxSize: '3' } }}
        gap="sm"
        onClick={onClick}
      >
        {count === 0 ? <LuCheck /> : <LuUpload />}
        {count === 0 ? 'Up to date' : 'Publish'}
        {count > 0 ? (
          // The badge uses the `primary` fill, or orange when conflicts exist.
          <Badge
            size="xs"
            variant="solid"
            bg={conflicts > 0 ? 'orange.600' : 'brand.600'}
            color="white"
            fontVariantNumeric="tabular-nums"
          >
            {count}
          </Badge>
        ) : null}
      </Button>
    </Tooltip>
  );
}
