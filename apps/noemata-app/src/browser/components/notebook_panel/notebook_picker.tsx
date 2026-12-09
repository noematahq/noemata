import { Box, Icon, Input, Popover, Portal, Span } from '@chakra-ui/react';
import { formatDistanceToNow } from 'date-fns/formatDistanceToNow';
import { useMemo, useState } from 'react';
import { LuFolderSearch, LuSearch } from 'react-icons/lu';
import { IconButton } from '../../ui/icon_button.tsx';
import { TypeaheadList } from '../typeahead/typeahead_list.tsx';
import { TypeaheadRow } from '../typeahead/typeahead_row.tsx';
import { TypeaheadEmptyState, TypeaheadErrorBanner } from '../typeahead/typeahead_status.tsx';
import { edgeRule } from '../../ui/rule.ts';
import type { NotebookSummary } from './use_notebook_list.ts';

export interface NotebookPickerProps {
  notebooks: readonly NotebookSummary[];
  loading: boolean;
  error?: string;
  /** Called when the picker opens, to (re)load the list. */
  onOpen(): void;
  /** Open the selected notebook by path. */
  onSelect(path: string): void;
  /** Seed the open state — used by stories to capture the open picker. */
  defaultOpen?: boolean;
}

/**
 * Folder-button → searchable popover of the workspace's notebooks, built on
 * the shared typeahead toolkit (the same surface/list/row/status pieces as the
 * agent's session picker).
 */
export function NotebookPicker({
  notebooks,
  loading,
  error,
  onOpen,
  onSelect,
  defaultOpen,
}: NotebookPickerProps) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const [query, setQuery] = useState('');

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? notebooks.filter((s) => s.label.toLowerCase().includes(needle)) : notebooks;
  }, [notebooks, query]);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => {
        setOpen(details.open);
        if (details.open) {
          onOpen();
        }
      }}
      positioning={{ placement: 'bottom-end' }}
    >
      <Popover.Trigger asChild>
        <IconButton size="xs" aria-label="Open a notebook">
          <LuFolderSearch />
        </IconButton>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content width="80" padding="none" overflow="hidden">
            <Box
              display="flex"
              alignItems="center"
              gap="sm"
              paddingX="md"
              color="fg.muted"
              {...edgeRule('bottom', 'border')}
              _focusWithin={edgeRule('bottom', 'colorPalette.focusRing')}
            >
              <Icon size="sm">
                <LuSearch />
              </Icon>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search notebooks…"
                border="none"
                paddingX="none"
                _focusVisible={{ outline: 'none' }}
                autoFocus
              />
            </Box>
            <Box maxH="72" overflowY="auto">
              {matches.length === 0 ? (
                <TypeaheadEmptyState isLoading={loading} emptyLabel="No notebooks" />
              ) : (
                <TypeaheadList>
                  {matches.map((notebook) => (
                    <TypeaheadRow
                      key={notebook.path}
                      compact
                      label={<Span truncate>{notebook.label}</Span>}
                      description={
                        notebook.updated
                          ? formatDistanceToNow(notebook.updated, { addSuffix: true })
                          : undefined
                      }
                      onSelect={() => {
                        onSelect(notebook.path);
                        setOpen(false);
                      }}
                    />
                  ))}
                </TypeaheadList>
              )}
            </Box>
            {error ? <TypeaheadErrorBanner error={new Error(error)} /> : null}
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
