import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Stack } from '@chakra-ui/react';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/md',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

/** A Markdown document with embedded cells, as the frame detail page renders one. */
function notebook(text: string): Block {
  return { '@block/box': { block: { '@block/md': text } } };
}

const HEADINGS = `# Heading 1

## Heading 2

### Heading 3

#### Heading 4

A paragraph with a [link](https://example.com), some *italic*, some **bold**,
and inline \`code\`.`;

const LISTS = `Unordered:

- first
- second
  - nested
  - nested with **bold**
- third

Ordered:

1. one
2. two
3. three`;

const BLOCKQUOTE = `> A quote that spans
> multiple lines, with **bold** inside.
>
> — Someone, somewhere`;

const FENCED_CODE = `Some intro text, then a fenced block:

\`\`\`typescript
function greet(name: string) {
  return \`hello, \${name}\`;
}
\`\`\`

…and a SQL block:

\`\`\`sql
SELECT count() FROM otel_traces WHERE ServiceName = 'claude-code';
\`\`\`

…and an un-tagged block (renders as plain code):

\`\`\`
just some text
no language hint
\`\`\``;

const GFM = `GFM extras (via remark-gfm):

| Tool       | Calls | p95 (ms) |
| ---------- | ----- | -------- |
| Bash       |   312 |      820 |
| Read       |   194 |       40 |
| Edit       |   120 |       55 |

- [x] task done
- [ ] task pending
- ~~strikethrough~~ still legible`;

const KITCHEN_SINK = `# Claude Code session report

A quick **summary** of session \`abc-123\`.

## Highlights

- 42 LLM calls (3 retries)
- Tools used: \`Read\`, \`Edit\`, \`Bash\`
- Cost: $0.42

> The agent spent most of its time on a single file.

\`\`\`bash
grep -rn "BlockText" packages/frames/src | head
\`\`\`

See the [trace](https://example.com/trace/abc-123) for details.`;

const WITH_FRONTMATTER = `---
title: 'Notebook'
description: 'Authored metadata, not prose.'
---

# Hello

The leading YAML frontmatter above is stripped in read mode — only this prose
should render.`;

export const Default = meta.story({
  name: 'Default (string shorthand)',
  render: () => <ElementStory block={{ '@block/md': '# Hello\n\nA short paragraph.' }} />,
});

export const Frontmatter = meta.story({
  name: 'Frontmatter (stripped in read mode)',
  render: () => <ElementStory block={{ '@block/md': WITH_FRONTMATTER }} />,
});

export const Headings = meta.story({
  name: 'Headings + inline',
  render: () => <ElementStory block={{ '@block/md': HEADINGS }} />,
});

export const Lists = meta.story({
  name: 'Lists',
  render: () => <ElementStory block={{ '@block/md': LISTS }} />,
});

export const Blockquote = meta.story({
  name: 'Blockquote',
  render: () => <ElementStory block={{ '@block/md': BLOCKQUOTE }} />,
});

export const FencedCode = meta.story({
  name: 'Fenced code (routed via @block/code)',
  render: () => <ElementStory block={{ '@block/md': FENCED_CODE }} />,
});

export const Gfm = meta.story({
  name: 'GFM (tables, tasks, strikethrough)',
  render: () => <ElementStory block={{ '@block/md': GFM }} />,
});

export const KitchenSink = meta.story({
  name: 'Kitchen sink',
  render: () => <ElementStory block={{ '@block/md': KITCHEN_SINK }} />,
});

export const WithExpression = meta.story({
  name: 'With expression',
  render: () => (
    <ElementStory
      block={{ '@block/md': { '@expr/literal': '## Live\n\nResolved via an expression.' } }}
    />
  ),
});

const WITH_CELL = `# Embedded blocks

Prose introduces a cell. The cell shows its **source** (collapsible) above the
block's live result, then prose continues — all in document order.

\`\`\`block
{ "@block/md": "**A live cell** — its result is rendered by the engine." }
\`\`\`

A closing paragraph after the cell.`;

const MULTIPLE_CELLS = `Two cells, interleaved with prose.

\`\`\`block
{ "@block/md": "First cell." }
\`\`\`

Between the cells.

\`\`\`block
{ "@block/text": { "text": "Second cell, a plain text block.", "color": "muted" } }
\`\`\`

After both cells.`;

const INVALID_CELL = `A cell whose source isn't a valid block renders an error in place of its result:

\`\`\`block
{ "title": "I forgot the @block/ key" }
\`\`\`

And a cell that isn't even JSON:

\`\`\`block
not json at all
\`\`\``;

export const WithCell = meta.story({
  name: 'Cells · prose + cell',
  render: () => <ElementStory block={notebook(WITH_CELL)} />,
});

export const MultipleCells = meta.story({
  name: 'Cells · multiple',
  render: () => <ElementStory block={notebook(MULTIPLE_CELLS)} />,
});

export const InvalidCell = meta.story({
  name: 'Cells · invalid',
  render: () => <ElementStory block={notebook(INVALID_CELL)} />,
});

const SIZES: Size[] = ['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl'];

const SIZE_SAMPLE = `### Heading

A paragraph with inline \`code\` at the same size as the words around it, long
enough to wrap and show the leading — which tightens as the type grows.

- a list item
- another`;

export const Sizes = meta.story({
  name: 'Sizes (authored `size`)',
  render: () => (
    <Stack gap="2xl">
      {SIZES.map((size) => (
        <ElementStory
          key={size}
          block={{ '@block/md': { text: `\`size: ${size}\`\n\n${SIZE_SAMPLE}`, size } }}
        />
      ))}
    </Stack>
  ),
});

export const DefaultSize = meta.story({
  name: 'Sizes · default (md) vs sm',
  render: () => (
    <Stack gap="2xl">
      <ElementStory block={{ '@block/md': `**default (md)**\n\n${SIZE_SAMPLE}` }} />
      <ElementStory block={{ '@block/md': { text: `**sm**\n\n${SIZE_SAMPLE}`, size: 'sm' } }} />
    </Stack>
  ),
});
