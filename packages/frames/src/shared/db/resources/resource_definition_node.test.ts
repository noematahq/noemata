import { expect, it, vi } from 'vitest';
import { ResourceDefinitionNode } from './resource_definition_node.ts';

it('keeps the parts of a definition without expressions and none for one that holds an expression', () => {
  const kept = new ResourceDefinitionNode('requests', '/resources/requests', {
    enabled: true,
    rollup: {
      from: 'spans',
      dimensions: ['ServiceName'],
      measures: ['RequestCount'],
      variants: { '1m': { grain: '1m' } },
    },
  });
  const evaluated = new ResourceDefinitionNode('requests', '/resources/requests', {
    enabled: true,
    rollup: {
      from: 'spans',
      dimensions: ['ServiceName'],
      measures: ['RequestCount'],
      where: { '@expr/literal': 'IsEntrySpan' },
      variants: { '1m': { grain: '1m' } },
    },
  });

  expect({
    kept: { holdsExpression: kept.holdsExpression, parts: kept.parts },
    evaluated: { holdsExpression: evaluated.holdsExpression, parts: evaluated.parts },
  }).toEqual({
    kept: {
      holdsExpression: false,
      parts: {
        table: 'spans',
        async: false,
        resource: {
          rollup: {
            dimensions: ['ServiceName'],
            measures: ['RequestCount'],
            variants: { '1m': { grain: '1m' } },
          },
        },
      },
    },
    evaluated: { holdsExpression: true, parts: null },
  });
  expect(kept.parts).toBe(kept.parts);
});

it('keeps the first validation of the template it is the body of', () => {
  const body = new ResourceDefinitionNode('body', '/templates/resources/body/reference', {
    column: { table: 'logs', expression: 'Body' },
  });
  const validates = vi.fn(() => false);

  expect([body.validTemplate(validates), body.validTemplate(validates)]).toEqual([false, false]);
  expect(validates).toHaveBeenCalledTimes(1);
});

it('parses a use on the first read and has none for a definition of one kind', () => {
  const use = (definition: ConstructorParameters<typeof ResourceDefinitionNode>[2]) =>
    new ResourceDefinitionNode('requests', '/resources/requests', definition).use;

  expect({
    shorthand: use({ enabled: true, use: '@frames/shared.templates.json#requests' }),
    params: use({
      enabled: true,
      use: { ref: '@frames/shared.templates.json#/resource/requests', params: { grain: '1m' } },
    }),
    authored: use({ enabled: true, column: { table: 'logs', expression: 'Body' } }),
  }).toEqual({
    shorthand: {
      ref: '@frames/shared.templates.json#/resource/requests',
      fileId: '@frames/shared.templates.json',
      name: 'requests',
      params: null,
    },
    params: {
      ref: '@frames/shared.templates.json#/resource/requests',
      fileId: '@frames/shared.templates.json',
      name: 'requests',
      params: { grain: '1m' },
    },
    authored: null,
  });
});
