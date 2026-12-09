import { QueryInvocationNode } from './query_invocation_node.ts';
import type { QueryNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';

/** One mark a document highlights nodes with, such as the nodes a run built. */
export interface QueryNodeMark {
  /** The CSS class of the mark: lowercase letters, digits, and dashes. */
  readonly name: string;
  /** The badge text of a marked node. */
  readonly label: string;
  /** The legend's explanation of the mark; the legend shows the label without one. */
  readonly description?: string;
  /** A CSS color for the mark's border and legend swatch. */
  readonly color: string;
}

/** One printed tree: a root node, a title, and the marks of its nodes. */
export interface QueryNodeSection {
  readonly title: string;
  readonly description?: string;
  readonly node: QueryNode;
  /** The names of the marks `node` carries in this section. */
  readonly marks?: (node: QueryNode) => readonly string[];
}

/** Sections printed under one heading. */
export interface QueryNodeGroup {
  readonly title: string;
  readonly description?: string;
  readonly sections: readonly QueryNodeSection[];
}

/** A document of printed query node trees. */
export interface QueryNodeDocument {
  readonly title: string;
  readonly description?: string;
  readonly marks: readonly QueryNodeMark[];
  readonly groups: readonly QueryNodeGroup[];
}

/** How {@link queryNodeHTML} describes each node beyond its body. */
export interface QueryNodeHTMLOptions {
  /** One line of text for `node`, such as its SQL, or `undefined` when it has none. */
  readonly text?: (node: QueryNode) => string | undefined;
  /**
   * A value `node` carries that the page shows collapsed under it, such as a
   * dialect's tree, or `undefined` when it carries none.
   */
  readonly carried?: (node: QueryNode) => unknown;
  /** The label of {@link carried} values. */
  readonly carriedLabel?: string;
  /** The tree depth below which nodes start collapsed; defaults to 4. */
  readonly openDepth?: number;
  /** Whether a node built by a cached constructor shows a `cached` badge; defaults to `true`. */
  readonly cachedBadge?: boolean;
}

/** The characters of a node's text the summary line shows. */
const TEXT_LIMIT = 220;
/** The characters of a carried value the page prints. */
const CARRIED_LIMIT = 6_000;

/**
 * A self-contained HTML page that prints each section's tree. A node prints
 * its kind, class, whether it is cached, its text, its plain body values,
 * and its child nodes under the body field that holds them. An invocation
 * prints its prepared body and its arguments by slot. A node that a section
 * reaches again prints as a link to its first occurrence, so shared subtrees
 * print once. Each node carries the marks of its section as CSS classes, and
 * the legend counts the distinct nodes of each mark.
 */
export function queryNodeHTML(
  document: QueryNodeDocument,
  options: QueryNodeHTMLOptions = {},
): string {
  const printer = new Printer(document.marks, options);
  const groups = document.groups.map((group) => printer.group(group)).join('\n');
  const legend = document.marks
    .map(
      (mark) =>
        `<li><span class="swatch" style="--mark:${escapeAttribute(mark.color)}"></span>${escapeHTML(mark.description ?? mark.label)}</li>`,
    )
    .join('');
  const markStyles = document.marks
    .map(
      (mark) =>
        `.node.mark-${mark.name} > summary, .leaf.mark-${mark.name} { border-left-color: ${mark.color}; background: color-mix(in srgb, ${mark.color} 14%, transparent); }\n.mark-label.mark-${mark.name} { background: color-mix(in srgb, ${mark.color} 35%, transparent); }`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHTML(document.title)}</title>
<style>
${STYLES}
${markStyles}
</style>
</head>
<body>
<header>
<h1>${escapeHTML(document.title)}</h1>
${document.description === undefined ? '' : `<p>${escapeHTML(document.description)}</p>`}
<ul class="legend">${legend}${
    options.cachedBadge === false
      ? ''
      : '<li><span class="badge">cached</span>built by a cached constructor</li>'
  }<li><span class="ref">↺ #n</span>a node printed earlier in the section</li></ul>
<p class="controls"><button type="button" data-open="1">Expand all</button> <button type="button" data-open="0">Collapse all</button></p>
</header>
<main>
${groups}
</main>
<script>
for (const button of document.querySelectorAll('button[data-open]')) {
  button.addEventListener('click', () => {
    const open = button.dataset.open === '1';
    for (const details of document.querySelectorAll('details.node')) details.open = open;
  });
}
</script>
</body>
</html>
`;
}

/** One labeled child of a printed node: a node, or a plain value beside the nodes. */
type Entry = { label: string; node: QueryNode } | { label: string; value: unknown };

class Printer {
  readonly #marks: readonly QueryNodeMark[];
  readonly #options: QueryNodeHTMLOptions;
  #section = 0;

  constructor(marks: readonly QueryNodeMark[], options: QueryNodeHTMLOptions) {
    this.#marks = marks;
    this.#options = options;
  }

  group(group: QueryNodeGroup): string {
    const sections = group.sections.map((section) => this.#printSection(section)).join('\n');
    return `<section class="group"><h2>${escapeHTML(group.title)}</h2>${
      group.description === undefined ? '' : `<p>${escapeHTML(group.description)}</p>`
    }${sections}</section>`;
  }

  #printSection(section: QueryNodeSection): string {
    const index = this.#section++;
    const ids = new Map<QueryNode, number>();
    const counts = new Map<string, number>();
    const marks = section.marks ?? (() => []);
    const body = this.#printNode(section.node, null, 0, ids, counts, marks, index);
    const tally = this.#marks
      .filter((mark) => (counts.get(mark.name) ?? 0) > 0)
      .map(
        (mark) =>
          `<span class="tally"><span class="swatch" style="--mark:${escapeAttribute(mark.color)}"></span>${counts.get(mark.name)} ${escapeHTML(mark.label)}</span>`,
      )
      .join(' ');
    return `<article class="section"><h3>${escapeHTML(section.title)}</h3>${
      section.description === undefined ? '' : `<p>${escapeHTML(section.description)}</p>`
    }<p class="counts">${ids.size} nodes${tally === '' ? '' : ` · ${tally}`}</p><div class="tree">${body}</div></article>`;
  }

  #printNode(
    node: QueryNode,
    label: string | null,
    depth: number,
    ids: Map<QueryNode, number>,
    counts: Map<string, number>,
    marks: (node: QueryNode) => readonly string[],
    section: number,
  ): string {
    const labelHTML = label === null ? '' : `<span class="field">${escapeHTML(label)}</span> `;
    const known = ids.get(node);
    if (known !== undefined) {
      return `<div class="leaf">${labelHTML}<a class="ref" href="#s${section}-n${known}">↺ ${escapeHTML(node.kind)} #${known}</a></div>`;
    }
    const id = ids.size;
    ids.set(node, id);
    const own = marks(node);
    for (const mark of own) {
      counts.set(mark, (counts.get(mark) ?? 0) + 1);
    }
    const entries = nodeEntries(node);
    // A node without child nodes prints its values on its own line.
    const leaf = entries.every((entry) => !('node' in entry));
    const valueHTML = (entry: { label: string; value: unknown }) =>
      `<span class="field">${escapeHTML(entry.label)}</span> <code>${escapeHTML(valueText(entry.value))}</code>`;
    const children = leaf
      ? ''
      : entries
          .map((entry) =>
            'node' in entry
              ? this.#printNode(entry.node, entry.label, depth + 1, ids, counts, marks, section)
              : `<div class="value">${valueHTML(entry)}</div>`,
          )
          .join('');
    const inline = leaf
      ? entries.map((entry) => ('node' in entry ? '' : ` ${valueHTML(entry)}`)).join('')
      : '';
    const text = this.#text(node);
    const carried = this.#carried(node);
    const cached = this.#options.cachedBadge !== false && QueryNodeBase.internedLevel(node) > 0;
    const summary = `${labelHTML}<span class="kind">${escapeHTML(node.kind)}</span> <span class="class">${escapeHTML(node.constructor.name)}</span> <span class="id">#${id}</span>${
      cached ? ' <span class="badge">cached</span>' : ''
    }${own.map((mark) => ` <span class="mark-label mark-${mark}">${escapeHTML(this.#markLabel(mark))}</span>`).join('')}${inline}${
      text === undefined || leaf ? '' : ` <code class="text">${escapeHTML(text)}</code>`
    }`;
    const classes = ['node', ...own.map((mark) => `mark-${mark}`)].join(' ');
    if (children === '' && carried === '') {
      const leafClasses = ['leaf', ...own.map((mark) => `mark-${mark}`)].join(' ');
      return `<div class="${leafClasses}" id="s${section}-n${id}">${summary}</div>`;
    }
    const open = depth < (this.#options.openDepth ?? 4) ? ' open' : '';
    return `<details class="${classes}" id="s${section}-n${id}"${open}><summary>${summary}</summary><div class="children">${carried}${children}</div></details>`;
  }

  #markLabel(name: string): string {
    return this.#marks.find((mark) => mark.name === name)?.label ?? name;
  }

  #text(node: QueryNode): string | undefined {
    const { text } = this.#options;
    if (text === undefined) {
      return undefined;
    }
    let value: string | undefined;
    try {
      value = text(node);
    } catch {
      return undefined;
    }
    if (value === undefined) {
      return undefined;
    }
    const line = value.replace(/\s+/g, ' ');
    return line.length > TEXT_LIMIT ? `${line.slice(0, TEXT_LIMIT)}…` : line;
  }

  #carried(node: QueryNode): string {
    const value = this.#options.carried?.(node);
    if (value === undefined) {
      return '';
    }
    const json = carriedJSON(value);
    const shown =
      json.length > CARRIED_LIMIT
        ? `${json.slice(0, CARRIED_LIMIT)}\n… ${json.length - CARRIED_LIMIT} more characters`
        : json;
    return `<details class="carried"><summary>${escapeHTML(this.#options.carriedLabel ?? 'carried')}</summary><pre>${escapeHTML(shown)}</pre></details>`;
  }
}

/**
 * The labeled children of `node`: for an invocation, its prepared body and
 * each argument under its slot; for a slot, its index and types; for any
 * other node, the nodes and plain values of its body, labeled by the path of
 * body fields that leads to them.
 */
function nodeEntries(node: QueryNode): Entry[] {
  if (QueryInvocationNode.is(node)) {
    const slots = node.template.slotNodes;
    const entries: Entry[] = [{ label: 'prepared body', node: node.prepared }];
    node.arguments.forEach((value, index) => {
      const slot = slots[index];
      const label = `slot ${index}${slot === undefined ? '' : ` ${valueText(slot.body.types)}`}`;
      collect(value, label, entries);
    });
    return entries;
  }
  if (QuerySlotNode.is(node)) {
    return [
      { label: 'index', value: node.body.index },
      { label: 'types', value: node.body.types },
    ];
  }
  const entries: Entry[] = [];
  const { body } = node as { body: unknown };
  if (isPlainObject(body)) {
    for (const [key, value] of Object.entries(body)) {
      collect(value, key, entries);
    }
  } else {
    collect(body, 'body', entries);
  }
  return entries;
}

/** Adds the nodes and plain values in `value` to `entries`, labeled by their path from `label`. */
function collect(value: unknown, label: string, entries: Entry[]): void {
  if (value instanceof QueryNodeBase) {
    entries.push({ label, node: value as QueryNode });
    return;
  }
  if (Array.isArray(value) && value.some(holdsNode)) {
    value.forEach((item, index) => collect(item, `${label}[${index}]`, entries));
    return;
  }
  if (isPlainObject(value) && holdsNode(value)) {
    for (const [key, item] of Object.entries(value)) {
      collect(item, `${label}.${key}`, entries);
    }
    return;
  }
  if (value !== undefined) {
    entries.push({ label, value });
  }
}

/** Whether `value` is or holds a query node through its arrays and plain objects. */
function holdsNode(value: unknown): boolean {
  if (value instanceof QueryNodeBase) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(holdsNode);
  }
  return isPlainObject(value) && Object.values(value).some(holdsNode);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** One line of a plain body value: JSON, with each node, bigint, map, and set spelled out. */
function valueText(value: unknown): string {
  const text = carriedJSON(value, 0);
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text;
}

/** `value` as JSON, indented by `indent`, with class instances named by their constructor. */
function carriedJSON(value: unknown, indent = 2): string {
  const seen = new Set<object>();
  return (
    JSON.stringify(
      value,
      (_key, item: unknown) => {
        if (typeof item === 'bigint') {
          return `${item}n`;
        }
        if (item instanceof QueryNodeBase) {
          return `<${item.kind} node>`;
        }
        if (item instanceof Map) {
          return Object.fromEntries([...item].map(([key, entry]) => [String(key), entry]));
        }
        if (item instanceof Set) {
          return [...item];
        }
        if (item !== null && typeof item === 'object') {
          if (seen.has(item)) {
            return '<repeated>';
          }
          seen.add(item);
          if (!Array.isArray(item) && !isPlainObject(item)) {
            return { [`<${item.constructor.name}>`]: { ...item } };
          }
        }
        return item;
      },
      indent,
    ) ?? String(value)
  );
}

function escapeHTML(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeAttribute(text: string): string {
  return escapeHTML(text).replaceAll("'", '&#39;');
}

const STYLES = `
:root {
  --bg: #fbfbfa; --fg: #1d1d1b; --muted: #6b6b66; --line: #dedcd6; --panel: #ffffff;
  --kind: #1f5fbf; --field: #8a5a00; --code: #2f2f2c; --badge: #e9e6df;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161615; --fg: #e8e6e1; --muted: #9a978f; --line: #34332f; --panel: #1e1e1c;
    --kind: #7fb0ff; --field: #e0b060; --code: #d8d6d0; --badge: #35342f;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
body { margin: 0; padding: 16px; background: var(--bg); color: var(--fg);
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
header, main { max-width: 1400px; margin: 0 auto; }
h1 { font-size: 22px; margin: 8px 0; }
h2 { font-size: 18px; margin: 32px 0 8px; border-bottom: 1px solid var(--line); padding-bottom: 4px; }
h3 { font-size: 15px; margin: 20px 0 4px; }
p { margin: 4px 0; color: var(--muted); }
.legend { display: flex; flex-wrap: wrap; gap: 8px 20px; list-style: none; padding: 0; margin: 12px 0; }
.legend li { display: flex; align-items: center; gap: 6px; }
.swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; background: var(--mark); margin-right: 4px; vertical-align: -1px; }
.tally { margin-right: 12px; color: var(--fg); }
.counts { font-size: 13px; }
.section { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin: 12px 0; }
.tree { overflow-x: auto; font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
details.node > summary { list-style-position: outside; margin-left: 14px; padding: 1px 6px; border-left: 3px solid transparent; border-radius: 3px; cursor: pointer; white-space: nowrap; }
.children { margin-left: 18px; border-left: 1px dotted var(--line); padding-left: 6px; }
.leaf, .value { margin-left: 14px; padding: 1px 6px; white-space: nowrap; }
.leaf { border-left: 3px solid transparent; border-radius: 3px; }
.kind { color: var(--kind); font-weight: 600; }
.class, .id { color: var(--muted); }
.field { color: var(--field); }
code { color: var(--code); }
.text { margin-left: 6px; }
.badge, .mark-label { font-size: 11px; padding: 0 5px; border-radius: 8px; background: var(--badge); color: var(--fg); }
.ref { color: var(--muted); }
.carried { margin: 2px 0 2px 14px; }
.carried > summary { color: var(--muted); cursor: pointer; }
.carried pre { margin: 4px 0; padding: 6px 8px; background: var(--bg); border: 1px solid var(--line); border-radius: 4px; max-height: 360px; overflow: auto; }
.controls button { font: inherit; padding: 2px 10px; border: 1px solid var(--line); border-radius: 4px; background: var(--panel); color: var(--fg); cursor: pointer; }
`;
