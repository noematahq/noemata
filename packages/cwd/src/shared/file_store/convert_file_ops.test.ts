import { describe, expect, it } from 'vitest';
import { VERSION_MUTABLE } from './file_store_version.ts';
import { createConverter } from './convert_file_ops.ts';

const ITEMS = [
  { entry: { path: 'docs/a.md', hash: 'h1', version: VERSION_MUTABLE, namespace: 'shared' } },
  { entry: { path: 'docs/b.md', hash: 'h2', version: VERSION_MUTABLE, namespace: 'shared' } },
  { entry: { path: 'docs/c.md', hash: 'h3', version: 'abc', namespace: 'repository' } },
  {
    entry: {
      path: '.shared/workflows/runs/r/meta.json',
      hash: 'h4',
      version: VERSION_MUTABLE,
      namespace: 'shared',
    },
  },
] as const;

describe('createConverter', () => {
  it('lists rows with the shared working layer', () => {
    const converter = createConverter();
    expect(converter.result.find({ items: [...ITEMS] }).items).toHaveLength(4);
  });
});
