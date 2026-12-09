import { LuChevronDown, LuChevronRight } from 'react-icons/lu';
import { IconButton } from '../../../ui/icon_button.tsx';

/**
 * Expand/collapse control for a nav row. It stays a separate button so a frame
 * that is both reachable and a parent can be opened by its label and expanded
 * by its chevron, and it is kept out of the row's height math so tree rows
 * match the rows of every other section.
 */
export function DisclosureButton({
  expanded,
  label,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  onToggle(): void;
}) {
  return (
    <IconButton
      variant="ghost"
      size="2xs"
      height="5"
      minHeight="5"
      minWidth="5"
      marginBlock="-2xs"
      aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded ? <LuChevronDown /> : <LuChevronRight />}
    </IconButton>
  );
}
