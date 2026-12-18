interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function hasClass(node: HastNode, className: string): boolean {
  const value = node.properties?.className;
  if (Array.isArray(value)) {
    return value.includes(className);
  }
  if (typeof value === 'string') {
    return value.split(/\s+/).includes(className);
  }
  return false;
}

/** Wraps each `<table>` element in a scrollable `<div class="table-wrap">` container. */
export function rehypeWrapTables() {
  return (tree: HastNode): void => {
    const visit = (node: HastNode): void => {
      if (!node.children) {
        return;
      }
      const alreadyWrapper = node.type === 'element' && hasClass(node, 'table-wrap');
      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i];
        if (!child) {
          continue;
        }
        if (child.type === 'element' && child.tagName === 'table' && !alreadyWrapper) {
          node.children[i] = {
            type: 'element',
            tagName: 'div',
            properties: { className: ['table-wrap'] },
            children: [child],
          };
          continue;
        }
        visit(child);
      }
    };
    visit(tree);
  };
}
