import { describe, expect, it } from 'vitest';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { levelContext, q, type QueryRenderContext } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { countBoundRootReads, selectTemplate } from '../testing/bound_root_reads.ts';
import { withRenderContext } from './render_context.ts';

describe('withRenderContext', () => {
  const ident = (name: string) => q.uncached.ident(name);
  const context: QueryRenderContext = { resolution: { interval: { value: 5, unit: 'minutes' } } };

  it('stamps the prepared body of an invocation and keeps its template and arguments', () => {
    const invocation = selectTemplate.bind({
      columns: [q.uncached.selectItem(ident('a'))],
      where: undefined,
      value: ident('v'),
    });
    const { result, rootReads } = countBoundRootReads(() => withRenderContext(invocation, context));
    expect({
      rootReads,
      expanded: expandInvocations(result).structuralKey,
      template: QueryInvocationNode.is(result) && result.template === selectTemplate,
      context: levelContext(result),
    }).toEqual({
      rootReads: 0,
      expanded: withRenderContext(expandInvocations(invocation), context).structuralKey,
      template: true,
      context,
    });
  });
});
