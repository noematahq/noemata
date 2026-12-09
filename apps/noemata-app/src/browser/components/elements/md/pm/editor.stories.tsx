import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';
import { proseStyles } from '../prose_styles.ts';
import NotebookReader from './editor.tsx';
import { NotebookEditContext, type NotebookEditHandle } from './notebook_edit_context.ts';

const SAMPLE = [
  '# Notebook',
  '',
  'Type here — **bold**, *italic*, lists, links, and code all work. Shift+Enter',
  'inside a code block stays in the block.',
  '',
  '- first',
  '- second',
  '',
  '| Metric | Value | Trend |',
  '| :--- | ---: | :---: |',
  '| Queries fired in the burst | 47 | up |',
  '| Rows read (cumulative) | 123 M | up |',
  '| Slowest single query | 52.8 s | flat |',
  '',
  '```sql',
  'select 1',
  '```',
  '',
  'Author a live block by typing a ```block fence with a block definition, then',
  'move the cursor out:',
  '',
  '```block',
  '{"@block/stat":{"value":42}}',
  '```',
  '',
].join('\n');

/**
 * Drives the editable notebook the way the notebook does: it owns the Markdown
 * and feeds edits straight back as `text`, with a stable `documentKey` so the
 * cursor survives the round-trip, and provides the edit context (including
 * `registerFocusEnd`) plus a tall click-to-focus wrapper like the panel does.
 * Cells are empty here (no engine), so embedded blocks render an empty result.
 */
function EditableHarness({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const focusEndRef = useRef<(() => void) | null>(null);
  const registerFocusEnd = useCallback((focus: (() => void) | null) => {
    focusEndRef.current = focus;
  }, []);
  const edit = useMemo<NotebookEditHandle>(
    () => ({ documentKey: 'story', onChange: setText, registerFocusEnd }),
    [registerFocusEnd],
  );
  const onBackgroundClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest('.ProseMirror')) {
      focusEndRef.current?.();
    }
  }, []);
  return (
    <NotebookEditContext.Provider value={edit}>
      <Box
        data-testid="np-bg"
        css={proseStyles}
        height="100vh"
        maxW="3xl"
        padding="2xl"
        onClick={onBackgroundClick}
      >
        <NotebookReader text={text} cells={[]} documentKey="story" onChange={setText} />
      </Box>
    </NotebookEditContext.Provider>
  );
}

const meta = preview.meta({
  title: 'Markdown/NotebookEditor',
  component: NotebookReader,
  parameters: { layout: 'fullscreen' },
});

export const Editable = meta.story({ render: () => <EditableHarness initial={SAMPLE} /> });

export const Empty = meta.story({ render: () => <EditableHarness initial="" /> });
