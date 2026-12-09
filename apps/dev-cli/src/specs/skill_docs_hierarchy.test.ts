import { describe, expect, it } from 'vitest';
import {
  BEGIN_MARKER,
  END_MARKER,
  injectHierarchy,
  MissingMarkersError,
  parseFrontmatter,
  renderHierarchy,
  type DocPage,
} from './skill_docs_hierarchy.ts';

describe('parseFrontmatter', () => {
  it('reads single-quoted title and description, unescaping doubled quotes', () => {
    const source = "---\ntitle: 'Views'\ndescription: 'It''s a layer: named once.'\n---\n\nBody.";
    expect(parseFrontmatter(source)).toEqual({
      title: 'Views',
      description: "It's a layer: named once.",
    });
  });

  it('reads double-quoted values and returns empty when there is no frontmatter', () => {
    expect(parseFrontmatter('---\ntitle: "Quoted"\n---')).toEqual({ title: 'Quoted' });
    expect(parseFrontmatter('# Just a heading')).toEqual({});
  });
});

describe('renderHierarchy', () => {
  const pages: DocPage[] = [
    { file: 'index.md', title: 'Home', description: 'Root.' },
    { file: 'pages/index.md', title: 'Pages', description: 'The surface.' },
    { file: 'frames/index.md', title: 'Frames', description: 'Entities.' },
    { file: 'frames/views.md', title: 'Views', description: 'The semantic layer.' },
    { file: 'pages/blocks/index.md', title: 'Blocks', description: 'Components.' },
    {
      file: 'pages/blocks/visualization.md',
      title: 'Visualization',
      description: 'Charts.',
    },
    { file: 'getting-started/index.md', title: 'Getting started', description: 'Begin.' },
  ];

  it('nests by directory, orders sections by SECTION_ORDER, and puts the root first', () => {
    expect(renderHierarchy(pages)).toBe(
      [
        '- `index.md` — **Home** — Root.',
        '  - `getting-started/index.md` — **Getting started** — Begin.',
        '  - `frames/index.md` — **Frames** — Entities.',
        '    - `frames/views.md` — **Views** — The semantic layer.',
        '  - `pages/index.md` — **Pages** — The surface.',
        '    - `pages/blocks/index.md` — **Blocks** — Components.',
        '      - `pages/blocks/visualization.md` — **Visualization** — Charts.',
      ].join('\n'),
    );
  });
});

describe('injectHierarchy', () => {
  it('replaces the content between the markers', () => {
    const skill = `intro\n\n${BEGIN_MARKER}\nold\n${END_MARKER}\n\noutro`;
    expect(injectHierarchy(skill, '- item')).toBe(
      `intro\n\n${BEGIN_MARKER}\n\n- item\n\n${END_MARKER}\n\noutro`,
    );
  });

  it('throws MissingMarkersError when the markers are absent', () => {
    expect(() => injectHierarchy('no markers here', '- item')).toThrow(MissingMarkersError);
  });
});
