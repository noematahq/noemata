import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';

const ENV = [
  '@expr/literal',
  '@expr/map',
  '@expr/json_parse',
  '@expr/unnest',
  '@expr/_fn',
] as const;

function source(): Table {
  return Table.fromArrays(
    { id: [1, 2], tags: [['a', 'b'], ['c']] },
    {
      columnMeta: {
        tags: { codec: 'json' },
      },
    },
  );
}

describe('@expr/unnest', () => {
  test('explodes the named column, copying siblings (object form)', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/unnest': { from: { '@expr/literal': source() }, column: 'tags' },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toEqual(['id', 'tags']);
    expect([...result].map((row) => ({ ...row }))).toEqual([
      { id: 1, tags: 'a' },
      { id: 1, tags: 'b' },
      { id: 2, tags: 'c' },
    ]);

    hooks.dispose();
  });

  test('tuple form is equivalent', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/unnest': [{ '@expr/literal': source() }, { column: 'tags' }],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect([...result].map((row) => ({ ...row }))).toEqual([
      { id: 1, tags: 'a' },
      { id: 1, tags: 'b' },
      { id: 2, tags: 'c' },
    ]);

    hooks.dispose();
  });

  test('parses then unnests a json array-of-objects column', async () => {
    const { hooks } = await createCompilerEnv([...ENV]);

    const raw = Table.fromArrays({
      id: [1],
      content: ['[{"type":"text","text":"hi"},{"type":"tool_use","name":"bash"}]'],
    });

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/unnest': {
            from: {
              '@expr/map': {
                from: { '@expr/literal': raw },
                as: { content: { '@expr/json_parse': {} } },
              },
            },
            column: 'content',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect([...result].map((row) => ({ ...row }))).toEqual([
      { id: 1, content: { type: 'text', text: 'hi' } },
      { id: 1, content: { type: 'tool_use', name: 'bash' } },
    ]);

    hooks.dispose();
  });
});
