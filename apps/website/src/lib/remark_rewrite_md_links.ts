import path from 'node:path';

interface MdastNode {
  type: string;
  url?: string;
  children?: MdastNode[];
}

/** The remark VFile, of which we only need the source path. */
interface VFileLike {
  path?: string;
  history?: string[];
}

/** A relative link to a `.md` file (optionally with a `#hash` or `?query`). */
function isRelativeMdLink(url: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return false; // absolute scheme (http:, mailto:, …)
  }
  if (url.startsWith('#')) {
    return false; // in-page anchor
  }
  return /\.md([#?]|$)/.test(url);
}

/** Returns the route directory for a source file under a `content/` root. */
function routeDirForFile(filePath: string | undefined): string | undefined {
  if (!filePath) {
    return undefined;
  }
  const marker = '/content/';
  const index = filePath.lastIndexOf(marker);
  if (index === -1) {
    return undefined;
  }
  const relative = filePath.slice(index + marker.length); // e.g. `docs/frames/views.md`
  return `/${path.posix.dirname(relative)}`; // e.g. `/docs/frames`
}

/** Rewrites a relative Markdown URL to its rendered route using the source page directory. */
function toRoute(url: string, routeDir: string | undefined): string {
  const [, p = '', rest = ''] = url.match(/^([^#?]*)(.*)$/) ?? [];
  const withoutExt = p.replace(/\.md$/, '');
  let route =
    routeDir && !withoutExt.startsWith('/') ? path.posix.join(routeDir, withoutExt) : withoutExt;
  route = route.replace(/(^|\/)index$/, '$1'); // collapse a trailing `index`
  if (!route.endsWith('/')) {
    route += '/';
  }
  return route + rest;
}

/** Rewrites relative `.md` links to routes with no extension and a trailing slash. */
export function remarkRewriteMdLinks() {
  return (tree: MdastNode, file?: VFileLike): void => {
    const routeDir = routeDirForFile(file?.path ?? file?.history?.at(-1));
    const visit = (node: MdastNode): void => {
      if (node.type === 'link' && typeof node.url === 'string' && isRelativeMdLink(node.url)) {
        node.url = toRoute(node.url, routeDir);
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}
