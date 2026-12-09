import { findNodeAtLocation, parseTree } from 'jsonc-parser';

/** Returns the top-level `$schema` string, or `undefined` when no string value exists. Accepts JSONC comments and trailing commas. */
export function extractSchemaRef(text: string): string | undefined {
  const tree = parseTree(text);
  if (!tree) {
    return undefined;
  }
  const node = findNodeAtLocation(tree, ['$schema']);
  return typeof node?.value === 'string' ? node.value : undefined;
}

/** Resolves a relative `$schema` path against the model URI. Absolute URLs and root-absolute paths return `undefined`. */
export function resolveRelativeSchemaUri(baseUri: string, ref: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref) || ref.startsWith('/')) {
    return undefined;
  }
  const match = baseUri.match(/^([a-z][a-z0-9+.-]*:\/\/[^/]*)(\/.*)?$/i);
  if (!match) {
    return undefined;
  }
  const origin = match[1];
  const baseDir = (match[2] ?? '/').replace(/\/[^/]*$/, '');
  const segments: string[] = [];
  for (const segment of `${baseDir}/${ref}`.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `${origin}/${segments.join('/')}`;
}
