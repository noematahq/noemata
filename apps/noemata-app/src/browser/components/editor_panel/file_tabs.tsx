import { Box, Flex, Icon, Text } from '@chakra-ui/react';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { LuTriangleAlert, LuX } from 'react-icons/lu';
import { CONTROL_HEIGHT } from '@noemata/ui';
import { IconButton } from '../../ui/icon_button.tsx';
import type { EditableFileHandle } from './editable_file_handle.ts';
import type { FileConflict } from './editor_store.ts';
import { disambiguateLabels } from './disambiguate_labels.ts';
import type { OverflowEdges } from './overflow_edges.ts';
import { useOverflowEdges } from './use_overflow_edges.ts';

export interface FileTabsProps {
  openPaths: readonly string[];
  activePath: string | null;
  handles: ReadonlyMap<string, EditableFileHandle>;
  conflicts: ReadonlyMap<string, FileConflict>;
  onSelect(path: string): void;
  onClose(path: string): void;
}

/**
 * Compact tab strip for the open files, sized to sit in the editor panel
 * header. The active tab has a muted background. The strip has no scrollbar:
 * a vertical wheel scrolls it sideways, and the active tab scrolls into view.
 * An edge that hides tabs fades out. Labels are disambiguated so files that
 * share a basename (e.g. several `index.frame.json`) stay distinguishable, with
 * the full path on hover. Each tab shows its state subtly — an unsaved dot, or a
 * conflict glyph — and a close control.
 */
export function FileTabs({
  openPaths,
  activePath,
  handles,
  conflicts,
  onSelect,
  onClose,
}: FileTabsProps) {
  const labels = useMemo(() => disambiguateLabels([...openPaths]), [openPaths]);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const edges = useOverflowEdges(stripRef, openPaths);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (openPaths.length === 0 || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) {
        return;
      }
      event.preventDefault();
      const current = activePath ? openPaths.indexOf(activePath) : -1;
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const next = openPaths[(current + delta + openPaths.length) % openPaths.length];
      if (next) {
        onSelect(next);
      }
    },
    [activePath, openPaths, onSelect],
  );

  if (openPaths.length === 0) {
    return null;
  }

  return (
    <Flex
      ref={stripRef}
      role="tablist"
      gap="2xs"
      minW={0}
      overflowX="auto"
      onKeyDown={handleKeyDown}
      onWheel={(event) => {
        if (event.deltaX === 0) {
          event.currentTarget.scrollLeft += event.deltaY;
        }
      }}
      css={{
        scrollbarWidth: 'none',
        '&::-webkit-scrollbar': { display: 'none' },
        maskImage: fadeMask(edges),
      }}
    >
      {openPaths.map((path) => (
        <FileTabItem
          key={path}
          path={path}
          label={labels.get(path) ?? path}
          isActive={path === activePath}
          handle={handles.get(path)}
          hasConflict={conflicts.has(path)}
          onSelect={onSelect}
          onClose={onClose}
        />
      ))}
    </Flex>
  );
}

/** A mask that fades out each edge of the tab strip that hides tabs. */
function fadeMask({ start, end }: OverflowEdges): string | undefined {
  if (!start && !end) {
    return undefined;
  }
  const fade = '{spacing.2xl}';
  return `linear-gradient(to right, transparent 0, black ${start ? fade : '0px'}, black calc(100% - ${end ? fade : '0px'}), transparent 100%)`;
}

interface FileTabItemProps {
  path: string;
  label: string;
  isActive: boolean;
  handle: EditableFileHandle | undefined;
  hasConflict: boolean;
  onSelect(path: string): void;
  onClose(path: string): void;
}

function FileTabItem({
  path,
  label,
  isActive,
  handle,
  hasConflict,
  onSelect,
  onClose,
}: FileTabItemProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isActive) {
      ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [isActive]);

  const subscribe = useCallback(
    (onChange: () => void) => handle?.subscribe(onChange) ?? (() => {}),
    [handle],
  );
  const isUnsaved = useSyncExternalStore(
    subscribe,
    () => handle?.hasUnsavedChanges ?? false,
    () => false,
  );

  return (
    <Flex
      ref={ref}
      role="tab"
      aria-selected={isActive}
      tabIndex={isActive ? 0 : -1}
      title={path}
      layerStyle="interactive"
      alignItems="center"
      gap="xs"
      flexShrink={0}
      height={CONTROL_HEIGHT.sm}
      maxW="48"
      paddingInlineStart="md"
      paddingInlineEnd="xs"
      borderRadius="sm"
      bg={isActive ? 'bg.muted' : undefined}
      color={isActive ? 'fg' : 'fg.muted'}
      onClick={() => onSelect(path)}
    >
      <Text fontSize="sm" truncate>
        {label}
      </Text>
      {hasConflict ? (
        <Icon color="fg.warning" boxSize="3.5" flexShrink={0}>
          <LuTriangleAlert />
        </Icon>
      ) : isUnsaved ? (
        <Box boxSize="2" borderRadius="full" bg="fg.muted" flexShrink={0} aria-label="Unsaved" />
      ) : null}
      <IconButton
        size="xs"
        variant="ghost"
        aria-label={`Close ${label}`}
        onClick={(event) => {
          event.stopPropagation();
          onClose(path);
        }}
      >
        <LuX />
      </IconButton>
    </Flex>
  );
}
