// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type * as Y from 'yjs';
import { PROSE_ISLAND_ATTR } from '../prose_styles.ts';
import { useSourceDoc } from './use_source_doc.ts';
import NotebookReader from './editor.tsx';
import {
  NotebookEditContext,
  type ApplyExternalChange,
  type NotebookEditHandle,
} from './notebook_edit_context.ts';

const liveSource = (doc: Y.Doc) => doc.getText('root').toString();

describe('useSourceDoc', () => {
  it('seeds the Yjs doc with the initial source', () => {
    const { result } = renderHook(({ source }) => useSourceDoc(source), {
      initialProps: { source: '{ "@block/stat": { "value": 1 } }' },
    });

    expect(liveSource(result.current)).toBe('{ "@block/stat": { "value": 1 } }');
  });

  it('reconciles the live source to an external source change without remounting the doc', () => {
    const { result, rerender } = renderHook(({ source }) => useSourceDoc(source), {
      initialProps: { source: '{ "@block/stat": { "value": 1 } }' },
    });
    const doc = result.current;

    rerender({ source: '{ "@block/stat": { "value": 42 } }' });

    expect(result.current).toBe(doc); // same doc instance, reconciled in place
    expect(liveSource(result.current)).toBe('{ "@block/stat": { "value": 42 } }');
  });

  it('is a no-op when the source matches the live text (the cell’s own mirror echo)', () => {
    const source = '{ "@block/stat": { "value": 1 } }';
    const { result, rerender } = renderHook(({ source }) => useSourceDoc(source), {
      initialProps: { source },
    });
    let edits = 0;
    result.current.getText('root').observe(() => {
      edits += 1;
    });

    rerender({ source });

    expect(edits).toBe(0);
    expect(liveSource(result.current)).toBe(source);
  });
});

// Replace the cell card with a stub that captures each cell's Yjs source doc, so
// the merge-coordination tests can simulate unsaved in-cell typing without
// mounting the real source editor.
const cardCapture = vi.hoisted(() => ({ docs: [] as Y.Doc[] }));
vi.mock('../../../notebook/notebook_block_card.tsx', () => ({
  NotebookBlockCard: (props: { doc: Y.Doc; children?: ReactNode }) => {
    cardCapture.docs.push(props.doc);
    return props.children ?? null;
  },
}));

const fence = (value: number) => `\`\`\`block\n{ "@block/stat": { "value": ${value} } }\n\`\`\``;
const USER_SOURCE = '{ "@block/stat": { "value": 7 } }';

/** Render an editable notebook and expose the cell doc, apply hook, and saved body. */
async function renderNotebook(text: string) {
  let apply: ApplyExternalChange | null = null;
  let saved = text;
  const host: NotebookEditHandle = {
    documentKey: 'doc',
    onChange() {},
    registerApplyExternal(fn) {
      apply = fn;
    },
  };
  render(
    <ChakraProvider value={defaultSystem}>
      <NotebookEditContext.Provider value={host}>
        <NotebookReader
          text={text}
          cells={[]}
          documentKey="doc"
          onChange={(md) => {
            saved = md;
          }}
        />
      </NotebookEditContext.Provider>
    </ChakraProvider>,
  );
  await waitFor(() => {
    expect(cardCapture.docs.length).toBeGreaterThan(0);
    expect(apply).toBeTruthy();
  });
  return {
    cellDoc: cardCapture.docs.at(-1)!,
    apply: apply!,
    savedBody: () => saved,
  };
}

/** Simulate the user typing into a cell without letting the save-mirror debounce fire. */
function typeInCell(doc: Y.Doc, source: string) {
  act(() => {
    const ytext = doc.getText('root');
    ytext.delete(0, ytext.length);
    ytext.insert(0, source);
  });
}

describe('read-only cells', () => {
  afterEach(() => {
    cleanup();
    cardCapture.docs.length = 0;
  });

  it('renders an untitled, unbound cell inline as a prose island and a bound cell as a card', async () => {
    const text = [
      fence(1),
      '',
      '```block title="Faults"',
      '{ "@block/stat": { "value": 2 } }',
      '```',
    ].join('\n');
    const { findByTestId } = render(
      <ChakraProvider value={defaultSystem}>
        <NotebookReader
          text={text}
          cells={[<div key="a" data-testid="cell-a" />, <div key="b" data-testid="cell-b" />]}
        />
      </ChakraProvider>,
    );

    const inline = await findByTestId('cell-a');
    await findByTestId('cell-b');
    expect(cardCapture.docs).toHaveLength(1);
    expect(inline.closest(`[${PROSE_ISLAND_ATTR}]`)).not.toBeNull();
  });
});

describe('applyExternal flushes unsaved cell edits before merging', () => {
  afterEach(() => {
    cleanup();
    cardCapture.docs.length = 0;
  });

  it('keeps the user’s unsaved edit and reports a conflict when the agent edits the same cell', async () => {
    const { cellDoc, apply, savedBody } = await renderNotebook(fence(1));
    typeInCell(cellDoc, USER_SOURCE);

    let conflicts = 0;
    act(() => {
      conflicts = apply(fence(1), fence(42));
    });

    expect(conflicts).toBe(1);
    expect(savedBody()).toContain('"value": 7'); // user's unsaved edit survived
    expect(savedBody()).not.toContain('"value": 42'); // agent's same-cell edit dropped
  });

  it('lands the agent’s edit to another region while preserving the unsaved cell edit', async () => {
    const base = `Intro.\n\n${fence(1)}`;
    const { cellDoc, apply, savedBody } = await renderNotebook(base);
    typeInCell(cellDoc, USER_SOURCE);

    let conflicts = 0;
    act(() => {
      conflicts = apply(base, base.replace('Intro.', 'Intro changed.'));
    });

    expect(conflicts).toBe(0);
    expect(savedBody()).toContain('Intro changed.'); // agent's prose edit applied
    expect(savedBody()).toContain('"value": 7'); // user's unsaved cell edit preserved
  });
});
