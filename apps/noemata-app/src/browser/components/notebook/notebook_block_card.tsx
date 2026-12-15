import { Box, chakra, HStack, Icon, Input, Spacer, Text } from '@chakra-ui/react';
import { useState, type ReactNode } from 'react';
import { LuChevronRight, LuPlay, LuScan } from 'react-icons/lu';
import type * as Y from 'yjs';
import type { CellLang } from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import type { EditorCompletionSource } from '../../editor/completion.ts';
import { Editor } from '../../editor/editor.tsx';
import { useEditorTheme } from '../../ui/editor/use_editor_theme.ts';
import { ElevatedSurfaceContext } from '../elements/elevated_surface_context.tsx';
import { PROSE_ISLAND_ATTR } from '../elements/md/prose_styles.ts';
import { HeaderChip } from '../../ui/header_chip.tsx';
import { NOTEBOOK_BLOCK_SCHEMA } from './notebook_block_schema.ts';

/** The editor auto-grows with content up to this many lines, then scrolls. */
const EDITOR_MAX_LINES = 12;

/**
 * A notebook block as a notebook cell: a slim header (a collapse toggle, the
 * frame and time-window controls, and a run button) above the cell's live
 * result. The cell's title belongs to the *result* — an editable heading above
 * the output (`children`), shown as a subdued "(Untitled)" when unnamed.
 *
 * The source editor is collapsed by default and expands on creation or a toggle
 * click. The cell runs explicitly (run button, or its host's keyboard/blur
 * triggers) rather than on every keystroke, so while there are unrun edits the
 * cell is `stale`: the run button is accented and the output is dimmed. The
 * result is passed in rather than rendered here, so the card stays presentational.
 */
export function NotebookBlockCard({
  doc,
  lang = 'block',
  title,
  frame,
  readOnly,
  stale,
  completionSource,
  focusGeneration,
  initialCursorOffset,
  onRun,
  onChangeTitle,
  frameControl,
  timeControl,
  onBackspaceEmpty,
  onArrowOutOfTop,
  onArrowOutOfBottom,
  onUndoBeyondStart,
  children,
}: {
  doc: Y.Doc;
  /** Cell language — a `@block/*` JSON definition (`'block'`) or a SQL query. */
  lang?: CellLang;
  /** Display title, shown in the header instead of the block/query type. */
  title?: string;
  /** Frame the cell binds to, shown as a chip (when no `frameControl` is given). */
  frame?: string;
  readOnly?: boolean;
  /** The cell has edits that haven't been run: accent the run button, dim output. */
  stale?: boolean;
  /** Context-aware completions for the block's query-text fields (edit mode). */
  completionSource?: EditorCompletionSource;
  /** When set, focuses the source editor (used to focus a freshly inserted block). */
  focusGeneration?: number;
  /** Character offset to place the cursor at when focused via `focusGeneration`. */
  initialCursorOffset?: number;
  /** Runs the cell now (the header run button). Omit in view mode. */
  onRun?(): void;
  /** Commits a new title (on blur / Enter). Omit to keep the title read-only. */
  onChangeTitle?(value: string): void;
  /** Interactive frame picker; falls back to a static chip from `frame`. */
  frameControl?: ReactNode;
  /**
   * The cell's time-window control. Always rendered — in view mode it is the
   * same chip, disabled — because the window is what produced the result below
   * it, so a reader needs it even when they can't change it.
   */
  timeControl?: ReactNode;
  /** Called when Backspace is pressed while the source is empty. */
  onBackspaceEmpty?(): void;
  /** Called when ArrowUp escapes the top of the source editor. */
  onArrowOutOfTop?(): void;
  /** Called when ArrowDown escapes the bottom of the source editor. */
  onArrowOutOfBottom?(): void;
  /** Called when Undo runs out of edits in the source editor. */
  onUndoBeyondStart?(): void;
  children: ReactNode;
}) {
  const theme = useEditorTheme();
  const isSql = lang === 'sql';

  // Collapsed by default; a freshly-inserted block opens to its editor (the
  // creator bumps `focusGeneration`, stable for this cell's lifetime). Toggle
  // clicks open/close; an open cell stays open until toggled again.
  const [expanded, setExpanded] = useState(() => Boolean(focusGeneration));

  // Local title draft so typing is smooth; committed to the host on blur/Enter.
  // Re-seeded during render when the title changes underneath us (e.g. an
  // external edit) — the React-recommended alternative to a sync effect.
  const [titleDraft, setTitleDraft] = useState(title ?? '');
  const [seededTitle, setSeededTitle] = useState(title);
  if (title !== seededTitle) {
    setSeededTitle(title);
    setTitleDraft(title ?? '');
  }
  const commitTitle = () => {
    const next = titleDraft.trim();
    if (next !== (title ?? '')) {
      onChangeTitle?.(next);
    }
  };

  // Edit mode supplies an interactive frame picker; otherwise fall back to a
  // static chip, which only appears when the cell actually carries a frame.
  const frameChip =
    frameControl ?? (frame ? <HeaderChip icon={<LuScan />} label={frame} title={frame} /> : null);

  const toggle = () => setExpanded((value) => !value);

  // The card sits inside prose, so it resets to the UI font.
  return (
    <Box contentEditable={false} my="lg" fontFamily="body">
      <Box borderInlineStartWidth="2px" borderColor="border">
        {/* Header — one row: the collapse toggle, the frame/time controls, and the
            run button (right). Clicking empty space toggles; the controls and run
            button handle their own clicks. */}
        <HStack
          gap="sm"
          minW={0}
          width="full"
          paddingInline="sm"
          paddingBlock="xs"
          cursor="pointer"
          onClick={toggle}
        >
          <chakra.button
            type="button"
            layerStyle="interactive"
            flexShrink={0}
            display="grid"
            placeItems="center"
            boxSize="7"
            borderRadius="xs"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse source' : 'Expand source'}
            onClick={(event) => {
              event.stopPropagation();
              toggle();
            }}
          >
            <Icon
              boxSize="3"
              color="fg.muted"
              transform={expanded ? 'rotate(90deg)' : undefined}
              transitionProperty="transform"
              transitionDuration="fast"
              transitionTimingFunction="ease-out"
            >
              <LuChevronRight />
            </Icon>
          </chakra.button>

          {frameChip}
          {timeControl}

          <Spacer />

          {onRun ? (
            <chakra.button
              type="button"
              layerStyle="interactive"
              flexShrink={0}
              display="flex"
              alignItems="center"
              gap="2xs"
              height="7"
              paddingInline="sm"
              borderRadius="xs"
              fontSize="sm"
              // Subdued once the result matches the editor; a touch more prominent
              // while there are unrun edits, nudging the user to re-run.
              bg={stale ? 'bg.emphasized' : undefined}
              color={stale ? 'fg' : 'fg.subtle'}
              fontWeight={stale ? 'medium' : 'normal'}
              title="Run cell (⌘↵)"
              onClick={(event) => {
                event.stopPropagation();
                onRun();
              }}
            >
              Run
              <Icon boxSize="3">
                <LuPlay />
              </Icon>
            </chakra.button>
          ) : null}
        </HStack>

        {expanded ? (
          <Box bg="bg" onMouseDown={(event) => event.stopPropagation()}>
            <Editor
              language={isSql ? 'sql' : 'json'}
              doc={doc}
              schema={isSql ? undefined : NOTEBOOK_BLOCK_SCHEMA}
              theme={theme}
              readOnly={readOnly}
              completionSource={completionSource}
              focusGeneration={focusGeneration}
              initialCursorOffset={initialCursorOffset}
              onRun={onRun}
              onBlur={onRun}
              onBackspaceEmpty={onBackspaceEmpty}
              onArrowOutOfTop={onArrowOutOfTop}
              onArrowOutOfBottom={onArrowOutOfBottom}
              onUndoBeyondStart={onUndoBeyondStart}
              autoGrowMaxLines={EDITOR_MAX_LINES}
              minimal
            />
          </Box>
        ) : null}
      </Box>

      <Box
        colorPalette="brand"
        borderInlineStartWidth="2px"
        borderColor="colorPalette.solid"
        paddingInlineStart="lg"
        paddingInlineEnd="md"
        paddingBlock="md"
      >
        {/* The title belongs to the result and is editable here; an unnamed cell
            reads as a subdued "(Untitled)". */}
        {onChangeTitle ? (
          <Input
            // Reads as the result's heading: no chrome at rest, and on focus a
            // neutral (not brand) underline — `colorPalette="gray"` keeps the
            // surrounding brand palette from tinting the focus.
            colorPalette="gray"
            bg="transparent"
            borderWidth="0"
            borderBottomWidth="1px"
            borderColor="transparent"
            borderRadius="none"
            paddingInline="none"
            paddingBlock="xs"
            height="auto"
            marginBottom="md"
            fontSize="md"
            fontWeight="normal"
            lineHeight="short"
            color="fg"
            placeholder="(Untitled)"
            _placeholder={{ color: 'fg.subtle' }}
            _focusVisible={{
              outline: 'none',
              boxShadow: 'none',
              borderColor: 'border.emphasized',
            }}
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.currentTarget.blur();
              }
            }}
          />
        ) : (
          <Text
            fontSize="lg"
            fontWeight="normal"
            lineHeight="short"
            marginBottom="md"
            color={title ? undefined : 'fg.subtle'}
            truncate
          >
            {title || '(Untitled)'}
          </Text>
        )}

        {/* The brand palette on the wrapper is only for the accent border; reset
            to neutral so the rendered block (e.g. a table's row hover/selection)
            doesn't pick up brand. The cell already frames its result (accent
            rule, heading, inset), so panels inside it flatten. A cell in a
            document sits inside the prose container, so the result is also a
            prose island — the block owns its spacing, not the document's. */}
        <ElevatedSurfaceContext.Provider value={true}>
          <Box
            {...{ [PROSE_ISLAND_ATTR]: '' }}
            colorPalette="gray"
            opacity={stale ? 0.5 : undefined}
            transitionProperty="opacity"
            transitionDuration="fast"
            transitionTimingFunction="ease-out"
          >
            {children}
          </Box>
        </ElevatedSurfaceContext.Provider>
      </Box>
    </Box>
  );
}
