import { Badge, Button, HStack, Stack, Text } from '@chakra-ui/react';
import { useMemo, useState, type ReactNode } from 'react';
import { outlineRule, overlayRule } from '../../ui/rule.ts';
import { CHANGE_KIND_PALETTE, type ChangeKind } from './change_kind.ts';
import { FileChangeRow, FileChangeRowList, type FileChangeSize } from './file_change_row.tsx';
import { FilePath } from './file_path.tsx';

/** The number of rows shown at first, and added by each "Show more". */
const FILE_CHANGE_PAGE_SIZE = 25;

/** A file that was added, modified, or deleted. */
export interface FileChange {
  path: string;
  kind: ChangeKind;
}

/**
 * Lists changed files in path order. Each row shows the change kind and path.
 * Opening a row shows its difference. At most one row is open. The list shows
 * the first `FILE_CHANGE_PAGE_SIZE` rows, or every row through the open row
 * when the open row appears later. A button below the list shows more rows.
 */
export function FileChangeList({
  changes,
  size,
  openPath,
  onOpen,
  renderDiff,
  renderLeading,
  renderActions,
}: {
  changes: readonly FileChange[];
  size: FileChangeSize;
  /** Path of the file whose difference is shown, or `null` when none is shown. */
  openPath: string | null;
  /** Sets the path whose difference is shown, or `null` to show none. */
  onOpen: (path: string | null) => void;
  /** Renders the open row's difference. It is mounted when the row opens. */
  renderDiff: (change: FileChange) => ReactNode;
  /** Renders the control before a row's header, such as a checkbox. It does not toggle the row. */
  renderLeading?: (change: FileChange) => ReactNode;
  /** Renders the buttons beside a row. They do not toggle the row. */
  renderActions: (change: FileChange) => ReactNode;
}) {
  const sorted = useMemo(
    () => [...changes].sort((a, b) => a.path.localeCompare(b.path)),
    [changes],
  );
  const [limit, setLimit] = useState(FILE_CHANGE_PAGE_SIZE);
  const shown = Math.max(limit, sorted.findIndex((change) => change.path === openPath) + 1);
  const hidden = sorted.length - shown;
  const list = (
    // The last row's rule shares the frame edge, leaving one line at the list's bottom.
    <FileChangeRowList openPath={openPath} onOpen={onOpen} {...overlayRule(outlineRule('border'))}>
      {sorted.slice(0, shown).map((change) => (
        <FileChangeRow
          key={change.path}
          path={change.path}
          open={change.path === openPath}
          size={size}
          depth={null}
          detail={renderDiff(change)}
          leading={renderLeading?.(change)}
          header={
            <>
              <Badge
                colorPalette={CHANGE_KIND_PALETTE[change.kind]}
                variant="subtle"
                size="xs"
                width="16"
                justifyContent="center"
                flexShrink={0}
              >
                {change.kind}
              </Badge>
              <FilePath path={change.path} />
            </>
          }
          actions={renderActions(change)}
        />
      ))}
    </FileChangeRowList>
  );
  if (hidden <= 0) {
    return list;
  }
  return (
    <Stack gap="sm">
      {list}
      <HStack gap="md">
        <Button
          size="xs"
          variant="secondary"
          onClick={() => setLimit(shown + FILE_CHANGE_PAGE_SIZE)}
        >
          Show {Math.min(hidden, FILE_CHANGE_PAGE_SIZE)} more
        </Button>
        <Text textStyle="caption" color="fg.muted">
          {shown} of {sorted.length} shown
        </Text>
      </HStack>
    </Stack>
  );
}
