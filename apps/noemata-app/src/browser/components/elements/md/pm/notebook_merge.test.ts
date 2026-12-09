import { describe, expect, it } from 'vitest';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NOTEBOOK_BLOCK } from './constants.ts';
import { mdSchema } from './extensions.ts';
import { mergeNotebookDocs } from './notebook_merge.ts';
import { parseMarkdownToDoc } from './parse.ts';
import { serializeDocToMarkdown } from './serialize.ts';

const BASE = `# Report

Intro prose.

\`\`\`block
{ "@block/stat": { "value": 1 } }
\`\`\`

Outro prose.`;

/** The agent rewrote the block's JSON; everything else is untouched. */
const AGENT_BLOCK_EDIT = BASE.replace('"value": 1', '"value": 42');

/** The agent appended a second block. */
const AGENT_APPEND = `${BASE}

\`\`\`block
{ "@block/stat": { "value": 7 } }
\`\`\``;

/** The agent removed the block entirely. */
const AGENT_DELETE = `# Report

Intro prose.

Outro prose.`;

/** The user edited the intro prose; everything else is untouched. */
const USER_PROSE_EDIT = BASE.replace('Intro prose.', 'Intro prose, with a user note.');

/** The user edited the same block the agent did. */
const USER_BLOCK_EDIT = BASE.replace('"value": 1', '"value": 99');

/** A frame/time-bound block, so an agent can re-bind it via the fence metadata. */
const BASE_BOUND = `# Report

\`\`\`block frame="services/checkout" from="A" to="B"
{ "@block/stat": { "value": 1 } }
\`\`\``;

/** The agent renamed the cell and re-bound its frame; the body is untouched. */
const AGENT_META_EDIT = `# Report

\`\`\`block title="Renamed" frame="services/cart" from="A" to="B"
{ "@block/stat": { "value": 1 } }
\`\`\``;

const doc = (markdown: string) => parseMarkdownToDoc(mdSchema, markdown, { cells: true });

/** Start position of the top-level child at `index`. */
function childStart(node: ProseMirrorNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) {
    pos += node.child(i).nodeSize;
  }
  return pos;
}

describe('notebook merge (3-way, node granularity)', () => {
  it('localizes a block-JSON edit to one notebook_block node’s source attribute', () => {
    const base = doc(BASE);
    const theirs = doc(AGENT_BLOCK_EDIT);

    expect(theirs.childCount).toBe(base.childCount);
    const differing = [...Array(base.childCount).keys()].filter(
      (i) => !theirs.child(i).eq(base.child(i)),
    );
    expect(differing).toHaveLength(1);

    const [i] = differing;
    expect(base.child(i).type.name).toBe(NOTEBOOK_BLOCK);
    expect(theirs.child(i).attrs.source).not.toBe(base.child(i).attrs.source);
    expect(theirs.child(i).attrs.title).toBe(base.child(i).attrs.title);
  });

  it('folds the agent’s block edit into a doc the user edited elsewhere, keeping both', () => {
    const { transform, conflicts } = mergeNotebookDocs({
      base: doc(BASE),
      mine: doc(USER_PROSE_EDIT),
      theirs: doc(AGENT_BLOCK_EDIT),
    });
    expect(conflicts).toBe(0);

    const merged = serializeDocToMarkdown(transform.doc);
    expect(merged).toContain('Intro prose, with a user note.');
    expect(merged).toContain('"value": 42');
    expect(merged).not.toContain('"value": 1');
  });

  it('merges an agent-appended block alongside a user prose edit', () => {
    const { transform, conflicts } = mergeNotebookDocs({
      base: doc(BASE),
      mine: doc(USER_PROSE_EDIT),
      theirs: doc(AGENT_APPEND),
    });
    expect(conflicts).toBe(0);

    const merged = serializeDocToMarkdown(transform.doc);
    expect(merged).toContain('Intro prose, with a user note.');
    expect(merged).toContain('"value": 1'); // original block kept
    expect(merged).toContain('"value": 7'); // appended block applied
  });

  it('merges an agent block deletion alongside a user prose edit', () => {
    const { transform, conflicts } = mergeNotebookDocs({
      base: doc(BASE),
      mine: doc(USER_PROSE_EDIT),
      theirs: doc(AGENT_DELETE),
    });
    expect(conflicts).toBe(0);

    const merged = serializeDocToMarkdown(transform.doc);
    expect(merged).toContain('Intro prose, with a user note.');
    expect(merged).toContain('Outro prose.');
    expect(merged).not.toContain('"value": 1'); // block removed by the agent
  });

  it('preserves a cursor in the user’s prose when the agent edits a later block', () => {
    const mine = doc(USER_PROSE_EDIT);
    const caret = childStart(mine, 1) + 1; // inside the intro paragraph (before the block)
    const { transform } = mergeNotebookDocs({
      base: doc(BASE),
      mine,
      theirs: doc(AGENT_BLOCK_EDIT),
    });
    expect(transform.mapping.map(caret)).toBe(caret);
  });

  it('flags a collision when both sides edit the same block and keeps the user’s', () => {
    const { transform, conflicts } = mergeNotebookDocs({
      base: doc(BASE),
      mine: doc(USER_BLOCK_EDIT),
      theirs: doc(AGENT_BLOCK_EDIT),
    });
    expect(conflicts).toBe(1);

    const merged = serializeDocToMarkdown(transform.doc);
    expect(merged).toContain('"value": 99'); // user's in-flight edit kept
    expect(merged).not.toContain('"value": 42'); // agent's skipped on conflict
  });

  it('folds an agent fence-metadata change (title/frame/time) into an untouched cell', () => {
    const { transform, conflicts } = mergeNotebookDocs({
      base: doc(BASE_BOUND),
      mine: doc(BASE_BOUND),
      theirs: doc(AGENT_META_EDIT),
    });
    expect(conflicts).toBe(0);
    const merged = serializeDocToMarkdown(transform.doc);
    expect(merged).toContain('title="Renamed"');
    expect(merged).toContain('frame="services/cart"');
  });

  it('keeps the user’s cell when an agent metadata change collides with a user body edit', () => {
    const { transform, conflicts } = mergeNotebookDocs({
      base: doc(BASE_BOUND),
      mine: doc(BASE_BOUND.replace('"value": 1', '"value": 99')),
      theirs: doc(AGENT_META_EDIT),
    });
    expect(conflicts).toBe(1);
    const merged = serializeDocToMarkdown(transform.doc);
    expect(merged).toContain('"value": 99'); // user's in-flight edit kept
    expect(merged).not.toContain('title="Renamed"'); // agent's metadata skipped on conflict
  });

  it('treats an identical concurrent insertion as agreement, not a conflict', () => {
    const appended = `${BASE}\n\nAppended by both sides.`;
    const { transform, conflicts } = mergeNotebookDocs({
      base: doc(BASE),
      mine: doc(appended),
      theirs: doc(appended),
    });
    expect(conflicts).toBe(0);
    const merged = serializeDocToMarkdown(transform.doc);
    // The shared insertion appears once, not duplicated and not flagged.
    expect(merged.match(/Appended by both sides\./g)).toHaveLength(1);
  });
});
