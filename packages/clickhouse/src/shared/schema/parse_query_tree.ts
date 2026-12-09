/**
 * General-purpose parser for ClickHouse EXPLAIN QUERY TREE output.
 *
 * The output is indentation-based (2 spaces per level). Each line is
 * either a **node** (`TYPE id: N, prop: val, ...`) or a **section
 * header** (e.g. `ARGUMENTS`, `WITH`, `PROJECTION`, `JOIN TREE`).
 * Sections act as labelled containers for the child nodes that follow
 * at a deeper indentation level.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QueryTreeNode {
  /** Node kind, e.g. `QUERY`, `FUNCTION`, `COLUMN`, `CONSTANT`, `LIST`, `IDENTIFIER`, `TABLE`, `MATCHER`. */
  type: string;

  /** Key-value properties parsed from the comma-separated list after the type. */
  properties: Map<string, string>;

  /**
   * Child nodes grouped by section name.
   * Section names come from indented labels like `ARGUMENTS`, `WITH`,
   * `PROJECTION`, `JOIN TREE`, `PROJECTION COLUMNS`, etc.
   * Nodes that appear directly (without a preceding section header) are
   * grouped under the empty string key `""`.
   */
  children: Map<string, QueryTreeNode[]>;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Count leading spaces (each indentation level = 2 spaces). */
function indentDepth(line: string): number {
  let count = 0;
  for (const ch of line) {
    if (ch === ' ') count++;
    else break;
  }
  return count;
}

/**
 * Determine whether a trimmed line is a section header (e.g. `ARGUMENTS`,
 * `WITH`, `PROJECTION`, `JOIN TREE`, `PROJECTION COLUMNS`).
 *
 * Section headers are ALL-CAPS words (possibly multi-word) with no `id:`
 * property or comma-separated key-value pairs after the first word group.
 *
 * A node line always has the pattern `TYPE id: N` or `TYPE id: N, ...`.
 */
function isSectionHeader(trimmed: string): boolean {
  // Section headers are purely uppercase words separated by spaces.
  // Node lines contain `id:` or have specific key-value pairs after them.
  // Heuristic: if the line does not contain a colon at all, it's a section header.
  // If it contains `id:`, it's a node.
  if (trimmed.includes('id:')) {
    return false;
  }
  // Could still be a node line that is very simple (like `ExpressionList`),
  // but in EXPLAIN QUERY TREE output from run_passes=0, all node lines
  // have `id:`. Section headers never do.
  return true;
}

/**
 * Parse comma-separated `key: value` properties from a string like
 * `id: 2, alias: DurationMs, function_name: divide, function_type: ordinary`.
 */
function parseProperties(raw: string): Map<string, string> {
  const props = new Map<string, string>();
  if (!raw) return props;

  // Split on `, ` but be careful with values that contain commas
  // (e.g. constant_value: 'hello, world'). Properties always have the
  // pattern `key: value` where key is a simple identifier.
  // We'll parse greedily from left to right, finding `key:` patterns.
  let remaining = raw;

  while (remaining.length > 0) {
    // Find the next `key:` pattern
    // Keys are word characters (letters, digits, underscores)
    const keyMatch = remaining.match(/^(\w+):\s*/);
    if (!keyMatch) break;

    const key = keyMatch[1];
    remaining = remaining.slice(keyMatch[0].length);

    // Find the value — everything until the next `, key:` or end of string
    const nextKeyIdx = findNextPropertyStart(remaining);
    const value =
      nextKeyIdx === -1
        ? remaining.trim()
        : remaining.slice(0, nextKeyIdx).replace(/,\s*$/, '').trim();

    props.set(key, value);

    if (nextKeyIdx === -1) break;
    remaining = remaining.slice(nextKeyIdx);
  }

  return props;
}

/**
 * Find the start of the next `key: value` pair in a string.
 * Returns -1 if there is no next property.
 */
function findNextPropertyStart(s: string): number {
  // Look for `, word:` pattern
  for (let i = 0; i < s.length - 1; i++) {
    if (s[i] === ',' && i + 1 < s.length) {
      // Skip whitespace after comma
      let j = i + 1;
      while (j < s.length && s[j] === ' ') j++;
      // Check for word character followed by colon
      const rest = s.slice(j);
      if (/^\w+:\s/.test(rest) || /^\w+$/.test(rest)) {
        return j;
      }
    }
  }
  return -1;
}

/**
 * Parse a single node line (already trimmed).
 *
 * Format: `TYPE id: N, key: val, key: val, ...`
 *
 * The type may be multiple words (e.g. `QUERY`, `JOIN TREE` as a node is
 * unlikely but we handle it). However, the type always ends before the
 * first `key:` pattern.
 */
function parseNodeLine(trimmed: string): QueryTreeNode {
  // Find where the properties start (first `word: ` pattern)
  const propStartMatch = trimmed.match(/\s(\w+):\s/);

  let typePart: string;
  let propsPart: string;

  if (propStartMatch && propStartMatch.index !== undefined) {
    typePart = trimmed.slice(0, propStartMatch.index).trim();
    propsPart = trimmed.slice(propStartMatch.index).trim();
  } else {
    typePart = trimmed;
    propsPart = '';
  }

  return {
    type: typePart,
    properties: parseProperties(propsPart),
    children: new Map(),
  };
}

// ---------------------------------------------------------------------------
// Line representation
// ---------------------------------------------------------------------------

interface ParsedLine {
  depth: number;
  trimmed: string;
  isSection: boolean;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Parse EXPLAIN QUERY TREE text output into a tree of {@link QueryTreeNode}.
 *
 * @param text - The full text output of `EXPLAIN QUERY TREE`.
 * @returns The root node (typically of type `QUERY`).
 */
export function parseQueryTree(text: string): QueryTreeNode {
  const rawLines = text.split('\n').filter((l) => l.trim().length > 0);

  const lines: ParsedLine[] = rawLines.map((line) => {
    const trimmed = line.trimEnd();
    const depth = indentDepth(trimmed);
    const content = trimmed.trim();
    return { depth, trimmed: content, isSection: isSectionHeader(content) };
  });

  if (lines.length === 0) {
    return { type: 'EMPTY', properties: new Map(), children: new Map() };
  }

  const [root] = parseNodeAtIndex(lines, 0);
  return root;
}

/**
 * Recursively parse a node and its children starting at `index`.
 * Returns the parsed node and the index after the last consumed line.
 */
function parseNodeAtIndex(lines: ParsedLine[], index: number): [QueryTreeNode, number] {
  const line = lines[index];
  const node = parseNodeLine(line.trimmed);
  const nodeDepth = line.depth;

  let i = index + 1;

  // Process children at deeper indentation levels
  while (i < lines.length) {
    const child = lines[i];

    // If we're back to the same or lesser depth, we're done with this node
    if (child.depth <= nodeDepth) {
      break;
    }

    if (child.isSection) {
      // This is a section header — collect all nodes under it
      const sectionName = child.trimmed;
      const sectionDepth = child.depth;
      const sectionNodes: QueryTreeNode[] = [];

      i++;

      while (i < lines.length) {
        const sectionChild = lines[i];

        if (sectionChild.depth <= sectionDepth) {
          break;
        }

        if (sectionChild.isSection) {
          // Nested section (e.g. PROJECTION COLUMNS inside QUERY has
          // lines like `ErrorCount UInt64` which are not nodes).
          // Treat them as leaf entries.
          // Actually, PROJECTION COLUMNS entries are `name type` pairs —
          // let's store them as special nodes.
          const nestedSectionName = sectionChild.trimmed;
          const nestedSectionDepth = sectionChild.depth;
          const nestedNodes: QueryTreeNode[] = [];

          i++;

          while (i < lines.length) {
            const nsc = lines[i];
            if (nsc.depth <= nestedSectionDepth) break;

            if (!nsc.isSection) {
              const [childNode, nextI] = parseNodeAtIndex(lines, i);
              nestedNodes.push(childNode);
              i = nextI;
            } else {
              // Leaf-like section content (e.g. "ErrorCount UInt64")
              // Store as a simple node
              nestedNodes.push({
                type: nsc.trimmed,
                properties: new Map(),
                children: new Map(),
              });
              i++;
            }
          }

          if (nestedNodes.length > 0) {
            const existing = node.children.get(nestedSectionName) ?? [];
            existing.push(...nestedNodes);
            node.children.set(nestedSectionName, existing);
          }

          continue;
        }

        const [childNode, nextI] = parseNodeAtIndex(lines, i);
        sectionNodes.push(childNode);
        i = nextI;
      }

      if (sectionNodes.length > 0) {
        const existing = node.children.get(sectionName) ?? [];
        existing.push(...sectionNodes);
        node.children.set(sectionName, existing);
      }
    } else {
      // Direct child node (no section header)
      const [childNode, nextI] = parseNodeAtIndex(lines, i);
      const existing = node.children.get('') ?? [];
      existing.push(childNode);
      node.children.set('', existing);
      i = nextI;
    }
  }

  return [node, i];
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

/**
 * Recursively collect all function names used in a node's subtree.
 */
export function collectFunctionNames(node: QueryTreeNode): Set<string> {
  const names = new Set<string>();

  if (node.type === 'FUNCTION') {
    const name = node.properties.get('function_name');
    if (name) names.add(name);
  }

  for (const children of node.children.values()) {
    for (const child of children) {
      for (const name of collectFunctionNames(child)) {
        names.add(name);
      }
    }
  }

  return names;
}

/**
 * Extract WITH clause aliases and their expression nodes from a parsed
 * QUERY TREE root (run_passes=0).
 *
 * Returns a map of alias name → expression node.
 */
export function extractWithAliases(root: QueryTreeNode): Map<string, QueryTreeNode> {
  const aliases = new Map<string, QueryTreeNode>();

  const withSection = root.children.get('WITH');
  if (!withSection) return aliases;

  // The WITH section contains a LIST node, which has the actual CSE nodes as direct children
  for (const listNode of withSection) {
    if (listNode.type !== 'LIST') continue;

    // The LIST's direct children are the CSE expression nodes
    const cseNodes = listNode.children.get('') ?? [];
    for (const cseNode of cseNodes) {
      const alias = cseNode.properties.get('alias');
      if (alias) {
        aliases.set(alias, cseNode);
      }
    }
  }

  return aliases;
}
