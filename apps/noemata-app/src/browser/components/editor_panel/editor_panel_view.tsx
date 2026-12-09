import { Box, HStack, Icon, Splitter, Stack, Text } from '@chakra-ui/react';
import { useEffect, type ReactNode } from 'react';
import { LuFolderClosed, LuFolderCode, LuFolderOpen } from 'react-icons/lu';
import type { EditorRevealTarget } from '../../editor/reveal_target.ts';
import type { PublishIssue } from '../../pages/workspace/publish_types.ts';
import { GradientIcon } from '../../ui/gradient_icon.tsx';
import { IconButton } from '../../ui/icon_button.tsx';
import { Tooltip } from '../../ui/tooltip.tsx';
import { useDimensions } from '../elements/util/use_dimensions.ts';
import { PanelHeader } from '../side_panel/panel_header.tsx';
import type { EditableFileHandle } from './editable_file_handle.ts';
import type { FileConflict } from './editor_store.ts';
import { ConflictBanner } from './conflict_banner.tsx';
import {
  browserSplitOf,
  editorPanelLayoutOf,
  SIDE_BY_SIDE_MIN_WIDTH,
} from './editor_panel_layout.ts';

const BROWSER_PANEL_ID = 'browser';
const EDITOR_PANEL_ID = 'editor';
import { FileEditor } from './file_editor.tsx';
import { FileFindings } from './file_findings.tsx';
import { FileStatusBar } from './file_status_bar.tsx';
import { FileTabs } from './file_tabs.tsx';

export interface EditorPanelViewProps {
  openPaths: readonly string[];
  activePath: string | null;
  handles: ReadonlyMap<string, EditableFileHandle>;
  conflicts: ReadonlyMap<string, FileConflict>;
  onSelect(path: string): void;
  onClose(path: string): void;
  onSave(): void;
  onAcceptRemote(): void;
  onKeepLocal(): void;
  focusGeneration?: number;
  /** A line/range to scroll into view on the next focus, if requested. */
  focusTarget?: EditorRevealTarget;
  /** Marks the pending focus request consumed (called by the editor on focus). */
  onFocused?(): void;
  /** Close the whole editor panel (distinct from {@link onClose}, which closes a tab). */
  onClosePanel(): void;
  /** Whether this is the last-focused panel — drives the header icon's gradient. */
  active?: boolean;
  /** The validation findings for the active file. */
  findings: readonly PublishIssue[];
  /** Scrolls the editor to a finding. */
  onRevealFinding(issue: PublishIssue): void;
  /** Adds findings to the agent prompt. */
  onAttachFindings(issues: readonly PublishIssue[]): void;
  /** Whether the user opened the file browser. */
  browserOpen: boolean;
  onBrowserOpenChange(open: boolean): void;
  /** The file browser element. */
  browser: ReactNode;
  /** The browser's share of the panel width when it shows beside the editor. */
  browserShare: number;
  onBrowserShareChange(share: number): void;
  /** Whether the overlay file of the active managed file exists. */
  overlayExists: boolean;
  /** Shows the folder at `path` in the file browser. */
  onRevealFolder(path: string): void;
  onOpenFile(path: string): void;
}

/**
 * Presentational editor surface: the shared panel header (folder-code icon,
 * the tabs of the open files, and the file browser toggle). Below the header,
 * the file browser and the editor share the panel as
 * {@link editorPanelLayoutOf} decides. The editor column holds an optional
 * conflict banner, the active file's validation findings, the Monaco editor,
 * and a status bar with the file's path and read-only state. A divider between
 * the browser and the editor sets the browser's share of the width. In a panel too narrow for both,
 * a new focus request for a file closes the browser so the file shows.
 */
export function EditorPanelView({
  openPaths,
  activePath,
  handles,
  conflicts,
  onSelect,
  onClose,
  onSave,
  onAcceptRemote,
  onKeepLocal,
  focusGeneration,
  focusTarget,
  onFocused,
  onClosePanel,
  active = false,
  findings,
  onRevealFinding,
  onAttachFindings,
  browserOpen,
  onBrowserOpenChange,
  browser,
  browserShare,
  onBrowserShareChange,
  overlayExists,
  onRevealFolder,
  onOpenFile,
}: EditorPanelViewProps) {
  const activeHandle = activePath ? handles.get(activePath) : undefined;
  const activeConflict = activePath ? conflicts.get(activePath) : undefined;
  const fileOpen = activePath !== null;
  const { ref: bodyRef, width: bodyWidth } = useDimensions<HTMLDivElement>();
  const layout = editorPanelLayoutOf({ width: bodyWidth, fileOpen, browserOpen });
  const narrow = bodyWidth < SIDE_BY_SIDE_MIN_WIDTH;
  const browserShown = layout !== 'editor';
  const split = browserSplitOf({ layout, width: bodyWidth, browserShare });
  useEffect(() => {
    if (focusGeneration !== undefined && narrow) {
      onBrowserOpenChange(false);
    }
  }, [focusGeneration, narrow, onBrowserOpenChange]);

  return (
    <Stack height="100%" gap="none">
      <PanelHeader
        onClose={onClosePanel}
        actions={
          fileOpen ? (
            <Tooltip content={browserShown ? 'Hide files' : 'Show files'} openDelay={300}>
              <IconButton
                size="xs"
                aria-label="File browser"
                aria-pressed={browserShown}
                variant="ghost"
                color={browserShown ? 'fg' : 'fg.muted'}
                bg={browserShown ? 'bg.emphasized' : undefined}
                onClick={() => onBrowserOpenChange(!browserOpen)}
              >
                {browserShown ? <LuFolderOpen /> : <LuFolderClosed />}
              </IconButton>
            </Tooltip>
          ) : null
        }
        title={
          <HStack gap="sm" minW="0">
            <GradientIcon active={active}>
              <Icon size="sm" color="fg.muted">
                <LuFolderCode />
              </Icon>
            </GradientIcon>
            {openPaths.length === 0 ? (
              <Text fontSize="sm" fontWeight="semibold" color="fg.muted">
                Files
              </Text>
            ) : (
              <FileTabs
                openPaths={openPaths}
                activePath={activePath}
                handles={handles}
                conflicts={conflicts}
                onSelect={onSelect}
                onClose={onClose}
              />
            )}
          </HStack>
        }
      />

      <Box ref={bodyRef} flexGrow={1} minH={0}>
        {/* The splitter stays mounted in every layout so showing the browser keeps the editor mounted. */}
        <Splitter.Root
          height="100%"
          panels={[
            { id: BROWSER_PANEL_ID, minSize: split.minSize[0] },
            { id: EDITOR_PANEL_ID, minSize: split.minSize[1] },
          ]}
          size={split.size}
          onResize={(details) => {
            const [browserSize] = details.size;
            // A layout change reports the collapsed sizes, which are not a share to keep.
            if (
              layout === 'browser-and-editor' &&
              browserSize !== undefined &&
              browserSize > 0 &&
              browserSize < 100
            ) {
              onBrowserShareChange(browserSize / 100);
            }
          }}
        >
          <Splitter.Panel id={BROWSER_PANEL_ID} minW={0}>
            {layout === 'editor' ? null : (
              <Box height="100%" width="100%">
                {browser}
              </Box>
            )}
          </Splitter.Panel>
          <Splitter.ResizeTrigger
            id={`${BROWSER_PANEL_ID}:${EDITOR_PANEL_ID}`}
            aria-label="Resize file browser"
            display={layout === 'browser-and-editor' ? undefined : 'none'}
          />
          <Splitter.Panel id={EDITOR_PANEL_ID} minW={0}>
            {layout === 'browser' ? null : (
              <Stack height="100%" minW={0} gap="none">
                {activeConflict ? (
                  <ConflictBanner
                    conflict={activeConflict}
                    onAcceptRemote={onAcceptRemote}
                    onKeepLocal={onKeepLocal}
                  />
                ) : null}

                {findings.length > 0 ? (
                  <FileFindings
                    findings={findings}
                    onReveal={onRevealFinding}
                    onAttach={onAttachFindings}
                  />
                ) : null}

                <Box flexGrow={1} minH={0}>
                  {activePath && activeHandle ? (
                    <FileEditor
                      activePath={activePath}
                      handle={activeHandle}
                      onSave={onSave}
                      focusGeneration={focusGeneration}
                      revealTarget={focusTarget}
                      onFocused={onFocused}
                    />
                  ) : null}
                </Box>

                {activePath && activeHandle ? (
                  <FileStatusBar
                    path={activePath}
                    access={activeHandle.access}
                    overlayExists={overlayExists}
                    onRevealFolder={onRevealFolder}
                    onOpenFile={onOpenFile}
                  />
                ) : null}
              </Stack>
            )}
          </Splitter.Panel>
        </Splitter.Root>
      </Box>
    </Stack>
  );
}
