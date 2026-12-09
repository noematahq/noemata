import { Box, Icon, Input, Popover, Portal, Span } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { LuScan, LuSearch } from 'react-icons/lu';
import type { FrameEntry } from '@noemata/frames/shared/store/frame_store_types.ts';
import { frameEntryFrameId } from '@noemata/frames/shared/store/frame_entry_frame_id.ts';

import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { TypeaheadList } from '../typeahead/typeahead_list.tsx';
import { TypeaheadRow } from '../typeahead/typeahead_row.tsx';
import { TypeaheadEmptyState } from '../typeahead/typeahead_status.tsx';
import { HeaderChip } from '../../ui/header_chip.tsx';
import { edgeRule } from '../../ui/rule.ts';

/** Debounce before each catalog query while typing (the catalog rebuilds per call). */
const SEARCH_DEBOUNCE_MS = 200;

/**
 * The cell header's frame control: a chip showing the bound frame, opening a
 * searchable popover over the workspace's frames (via {@link FrameCatalog}).
 * Selecting binds the cell to that frame ID; the chip's clear
 * (×) unbinds it.
 */
export function CellFramePicker({
  frame,
  onChange,
}: {
  /** The frame id the cell is bound to, or undefined. */
  frame?: string;
  /** Bind (id) or unbind (null) the cell's frame. */
  onChange(frame: string | null): void;
}) {
  const { frameCatalog, frameTitles } = useWorkspaceContext();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<FrameEntry[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      frameCatalog
        .find(query, { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) {
            setEntries(result);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, frameCatalog]);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => {
        setOpen(details.open);
        if (details.open) {
          setQuery('');
        }
      }}
      positioning={{ placement: 'bottom-end', gutter: 4 }}
      lazyMount
      unmountOnExit
    >
      <Popover.Anchor minW={0}>
        <HeaderChip
          icon={<LuScan />}
          label={frame}
          placeholder="Set frame"
          title={frame}
          onClick={() => setOpen(true)}
          onClear={frame ? () => onChange(null) : undefined}
        />
      </Popover.Anchor>
      <Portal>
        <Popover.Positioner>
          {/* The popover is portaled but a React-tree descendant of the cell
              header, so synthetic clicks would bubble to the header's collapse
              toggle; stop them here. */}
          <Popover.Content
            width="80"
            padding="none"
            overflow="hidden"
            onClick={(event) => event.stopPropagation()}
          >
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
                placeholder="Search frames…"
                border="none"
                paddingX="none"
                _focusVisible={{ outline: 'none' }}
                autoFocus
              />
            </Box>
            <Box maxH="72" overflowY="auto">
              {entries.length === 0 ? (
                <TypeaheadEmptyState isLoading={loading} emptyLabel="No frames" />
              ) : (
                <TypeaheadList>
                  {entries.map((entry) => {
                    const id = frameEntryFrameId(entry);
                    return (
                      <TypeaheadRow
                        key={id}
                        compact
                        label={
                          <Span truncate>
                            {frameTitles.render(entry.title, entry.params ?? {})}
                          </Span>
                        }
                        description={id}
                        onSelect={() => {
                          onChange(id);
                          setOpen(false);
                        }}
                      />
                    );
                  })}
                </TypeaheadList>
              )}
            </Box>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
