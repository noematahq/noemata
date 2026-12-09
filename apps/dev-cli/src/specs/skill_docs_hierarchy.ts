/**
 * Pure helpers for building the docs information hierarchy injected into the
 * `noemata-overview` skill. Kept free of IO and side effects so the rendering
 * and ordering logic can be unit-tested; {@link ./generate_skill_docs.ts} wires
 * these to the filesystem.
 */

import { injectBetweenMarkers, MissingMarkersError } from './skill_markers.ts';

export { MissingMarkersError };

/** A docs page: its path relative to the docs root, plus its frontmatter. */
export interface DocPage {
  /** Path relative to the docs root, e.g. `frames/views.md`. */
  file: string;
  title: string;
  description: string;
}

interface TreeNode {
  /** Path segment (directory or file name). */
  name: string;
  /** Present when this node is a page (a `.md` file or a directory's `index.md`). */
  page?: DocPage;
  children: Map<string, TreeNode>;
}

export const BEGIN_MARKER = '<!-- BEGIN GENERATED: docs-hierarchy -->';
export const END_MARKER = '<!-- END GENERATED: docs-hierarchy -->';

/** Top-level section order, mirroring the docs sidebar; unlisted sections sort after, alphabetically. */
const SECTION_ORDER = [
  'getting-started',
  'frames',
  'pages',
  'workflows',
  'integrations',
  'accelerators',
  'agents',
  'workspace',
  'connect-data',
  'reference',
];

/** Parses the single-line `title` / `description` frontmatter values from a Markdown source. */
export function parseFrontmatter(source: string): { title?: string; description?: string } {
  const match = source.match(/^---\n([\s\S]*?)\n---/);
  if (!match) {
    return {};
  }
  const lines = match[1].split('\n');
  const read = (key: string): string | undefined => {
    const line = lines.find((entry) => entry.startsWith(`${key}:`));
    if (!line) {
      return undefined;
    }
    let value = line.slice(key.length + 1).trim();
    if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1).replace(/''/g, "'");
    } else if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\"/g, '"');
    }
    return value;
  };
  return { title: read('title'), description: read('description') };
}

/** Builds a directory tree from the flat page list, attaching each page to its node. */
function buildTree(pages: readonly DocPage[]): TreeNode {
  const root: TreeNode = { name: '', children: new Map() };
  for (const page of pages) {
    const segments = page.file.split('/');
    const isIndex = segments[segments.length - 1] === 'index.md';
    // A directory `index.md` describes its directory node; any other file is a leaf.
    const nodePath = isIndex ? segments.slice(0, -1) : segments;
    let node = root;
    for (const segment of nodePath) {
      let child = node.children.get(segment);
      if (!child) {
        child = { name: segment, children: new Map() };
        node.children.set(segment, child);
      }
      node = child;
    }
    node.page = page;
  }
  return root;
}

/** Orders siblings by SECTION_ORDER at the root, then alphabetically by segment name. */
function orderChildren(node: TreeNode, isRoot: boolean): TreeNode[] {
  return [...node.children.values()].sort((a, b) => {
    if (isRoot) {
      const ai = SECTION_ORDER.indexOf(a.name);
      const bi = SECTION_ORDER.indexOf(b.name);
      if (ai !== -1 || bi !== -1) {
        return (ai === -1 ? Infinity : ai) - (bi === -1 ? Infinity : bi);
      }
    }
    return a.name.localeCompare(b.name);
  });
}

function renderNode(node: TreeNode, depth: number, lines: string[]): void {
  if (node.page) {
    const indent = '  '.repeat(depth);
    const { file, title, description } = node.page;
    const suffix = description ? ` — ${description}` : '';
    lines.push(`${indent}- \`${file}\` — **${title}**${suffix}`);
  }
  // A page node renders its children one level deeper; a bare directory keeps the depth.
  const childDepth = node.page ? depth + 1 : depth;
  for (const child of orderChildren(node, node.name === '')) {
    renderNode(child, childDepth, lines);
  }
}

/** Renders the page list as a nested Markdown bullet hierarchy (root index first, then sections). */
export function renderHierarchy(pages: readonly DocPage[]): string {
  const root = buildTree(pages);
  const lines: string[] = [];
  const rootPage = root.page;
  if (rootPage) {
    lines.push(`- \`${rootPage.file}\` — **${rootPage.title}** — ${rootPage.description}`);
  }
  for (const child of orderChildren(root, true)) {
    renderNode(child, rootPage ? 1 : 0, lines);
  }
  return lines.join('\n');
}

/** Replaces the content between the docs-hierarchy markers in `skill` with `hierarchy`. */
export function injectHierarchy(skill: string, hierarchy: string): string {
  return injectBetweenMarkers(skill, BEGIN_MARKER, END_MARKER, hierarchy);
}
