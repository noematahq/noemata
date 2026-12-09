import { describe, expect, it } from 'vitest';
import { readModuleImports } from './module_imports.ts';

describe('readModuleImports', () => {
  it('separates imports that are loaded at run time from type-only imports', () => {
    const source = [
      `import defaultExport, { named } from './value.ts';`,
      `import * as namespace from './namespace.ts';`,
      `import './side_effect.ts';`,
      `import {} from './empty_bindings.ts';`,
      `import { type A, b } from './mixed.ts';`,
      `import type { T } from './type_clause.ts';`,
      `import { type U, type V } from './type_bindings.ts';`,
      `export { c } from './reexport.ts';`,
      `export * from './star.ts';`,
      `export type { W } from './type_reexport.ts';`,
      `export { type X } from './type_reexport_bindings.ts';`,
      `const lazy = () => import('./lazy.ts');`,
      `const computed = (name: string) => import(name);`,
      `type Remote = import('./type_query.ts').Remote;`,
    ].join('\n');

    expect(readModuleImports('module.ts', source)).toEqual({
      value: [
        './value.ts',
        './namespace.ts',
        './side_effect.ts',
        './empty_bindings.ts',
        './mixed.ts',
        './reexport.ts',
        './star.ts',
        './lazy.ts',
      ],
      typeOnly: [
        './type_clause.ts',
        './type_bindings.ts',
        './type_reexport.ts',
        './type_reexport_bindings.ts',
        './type_query.ts',
      ],
      urls: [],
      resolved: [],
    });
  });

  it('reads an `import()` call with whitespace or a comment before the parenthesis', () => {
    const source = [
      `const spaced = () => import ('./spaced.ts');`,
      `const wrapped = () => import`,
      `  ('./wrapped.ts');`,
      `const commented = () => import /* lazy */ ('./commented.ts');`,
      `const lineCommented = () => import // lazy`,
      `  ('./line_commented.ts');`,
      `type Remote = typeof import ('./type_query.ts');`,
    ].join('\n');

    expect(readModuleImports('module.ts', source)).toEqual({
      value: ['./spaced.ts', './wrapped.ts', './commented.ts', './line_commented.ts'],
      typeOnly: ['./type_query.ts'],
      urls: [],
      resolved: [],
    });
  });

  it('reads JSX modules', () => {
    const source = `import { Box } from './box.tsx';\nexport const App = () => <Box />;`;
    expect(readModuleImports('app.tsx', source)).toEqual({
      value: ['./box.tsx'],
      typeOnly: [],
      urls: [],
      resolved: [],
    });
  });

  it('reads static paths from `new URL(path, import.meta.url)`', () => {
    const source = [
      `const data = new URL('./data.json', import.meta.url);`,
      `const packs = new URL(`,
      `  '../packs/',`,
      `  import.meta.url,`,
      `);`,
      `const templated = new URL(\`../packs/\${name}/frames/index.json\`, import.meta.url);`,
      `const noDirectory = new URL(\`\${name}.json\`, import.meta.url);`,
      `const otherBase = new URL('./other.json', base);`,
      `const absolute = new URL('https://example.com/');`,
    ].join('\n');
    expect(readModuleImports('module.ts', source)).toEqual({
      value: [],
      typeOnly: [],
      urls: ['./data.json', '../packs/', '../packs/'],
      resolved: [],
    });
  });

  it('collects literal specifiers passed to `import.meta.resolve`', () => {
    const source = [
      `const worker = new URL(import.meta.resolve('@fixture/alpha/worker.ts'));`,
      `const sibling = import.meta.resolve('./sibling.ts');`,
      `const computed = import.meta.resolve(\`\${name}/package.json\`);`,
      `const other = resolver.resolve('./other.ts');`,
    ].join('\n');
    expect(readModuleImports('module.ts', source)).toEqual({
      value: [],
      typeOnly: [],
      urls: [],
      resolved: ['@fixture/alpha/worker.ts', './sibling.ts'],
    });
  });
});
