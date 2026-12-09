import { describe, expect, it } from 'vitest';
import { locateEntry } from './entry_location.ts';

const BASE = '@frames/svc/checkout.workflows.json';
const OVERLAY = '@frames/svc/checkout.workflows.overrides.json';

const FILES: Record<string, string> = {
  [BASE]: '{\n  "workflows": {\n    "errors": {},\n    "latency": {}\n  }\n}\n',
  [OVERLAY]: '{\n  "workflows": {\n    "latency": { "enabled": true }\n  }\n}\n',
  '@frames/svc/index.frame.json': '{}',
};

async function readText(path: string): Promise<string | null> {
  return FILES[path] ?? null;
}

describe('locateEntry', () => {
  it('opens the overlay when it defines the entry, and the base file otherwise', async () => {
    const results = await Promise.all([
      locateEntry(BASE, 'latency', readText),
      locateEntry(BASE, 'errors', readText),
      locateEntry(BASE, 'missing', readText),
      locateEntry('@frames/svc/index.frame.json', 'errors', readText),
      locateEntry('@frames/other/a.resources.json', 'x', readText),
    ]);

    expect(results).toEqual([
      { path: OVERLAY, target: { line: 3, column: 16 } },
      { path: BASE, target: { line: 3, column: 15 } },
      { path: BASE, target: null },
      { path: '@frames/svc/index.frame.json', target: null },
      { path: '@frames/other/a.resources.json', target: null },
    ]);
  });
});
