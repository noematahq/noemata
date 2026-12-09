import { LuPencil } from 'react-icons/lu';
import { IconButton } from '../../ui/icon_button.tsx';
import { Tooltip } from '../../ui/tooltip.tsx';

/** Opens a row's file in the editor. */
export function FileEditButton({ path, onEdit }: { path: string; onEdit: (path: string) => void }) {
  return (
    <Tooltip content="Edit this file" openDelay={300}>
      <IconButton
        aria-label={`Edit ${path}`}
        size="xs"
        variant="ghost"
        colorPalette="gray"
        color="fg.muted"
        // Use a contrasting hover fill because the row already has a hover fill.
        layerStyle="barButton"
        onClick={() => onEdit(path)}
      >
        <LuPencil />
      </IconButton>
    </Tooltip>
  );
}
