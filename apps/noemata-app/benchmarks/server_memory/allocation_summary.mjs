import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { resolve } from 'node:path';
const [file, output, mapDirectory = 'apps/noemata-app/.build/server'] = process.argv.slice(2);
const profile = JSON.parse(readFileSync(file, 'utf8'));
const maps = new Map();
/** @param {import('node:inspector').Runtime.CallFrame} frame */
function original(frame) {
  const relative = frame.url.replace('file:///app/', '');
  if (relative === frame.url) {
    return null;
  }
  const path = resolve(mapDirectory, relative.replace('vendor/app/.build/server/', '') + '.map');
  if (!maps.has(path)) {
    maps.set(path, existsSync(path) ? new SourceMap(JSON.parse(readFileSync(path, 'utf8'))) : null);
  }
  const entry = maps.get(path)?.findEntry(frame.lineNumber, frame.columnNumber);
  if (!entry?.originalSource || entry.originalSource.includes('node_modules')) {
    return null;
  }
  const source = /(?:packages|apps)\/.*/.exec(entry.originalSource)?.[0];
  return source ? `${source}:${entry.originalLine + 1} ${entry.name ?? frame.functionName}` : null;
}
const owners = new Map();
const stacks = new Map();
let total = 0;
/** @param {import('node:inspector').HeapProfiler.SamplingHeapProfileNode} node @param {string} parent @param {string[]} ancestors */
function visit(node, parent, ancestors = []) {
  const mapped = original(node.callFrame);
  const owner = mapped ?? parent;
  const chain = mapped ? [...ancestors, mapped] : ancestors;
  if (node.selfSize > (stacks.get(owner)?.bytes ?? 0)) {
    stacks.set(owner, { bytes: node.selfSize, frames: chain });
  }
  total += node.selfSize;
  owners.set(owner, (owners.get(owner) ?? 0) + node.selfSize);
  for (const child of node.children) {
    visit(child, owner, chain);
  }
}
visit(profile.head, 'runtime / dependencies');
writeFileSync(
  output,
  JSON.stringify(
    {
      allocatedBytes: total,
      owners: Object.fromEntries([...owners].sort((a, b) => b[1] - a[1])),
      representativeStacks: Object.fromEntries(
        [...owners]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 20)
          .map(([owner]) => [owner, stacks.get(owner)]),
      ),
    },
    null,
    2,
  ),
);
