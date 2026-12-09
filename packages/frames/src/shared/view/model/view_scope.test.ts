import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { predicateText, serializeRouteScope } from '../../testing/predicate_text.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';
import {
  viewScopeFor,
  type BoundViewScope,
  viewScope,
  boundScopePredicates,
} from './view_scope.ts';

function serialize({ scope, values }: BoundViewScope): object {
  return { scope: serializeRouteScope(scope), values };
}

function frame(scope: FrameDefinition['scope']): MergedDocument<'frame_definition'> {
  return documentFromDefinition(
    frameDocumentKind,
    { scope, view: { tables: {} } },
    { path: '@frames/f.frame.json' },
  );
}

const HOST = frame({ params: ['ServiceName'], where: "Tier = 'backend'" });

describe('viewScopeFor', () => {
  it('compares every bound param and applies every where, root first', () => {
    expect(
      serialize(
        viewScopeFor(
          testInterning.cached,
          [HOST, frame({ params: [{ Workflow: 'DetectionName' }], where: 'IsDetection' })],
          { ServiceName: 'checkout', Workflow: 'errors' },
          {},
          { frameId: '+/detections/errors', hostFrameId: '' },
        ),
      ),
    ).toEqual({
      scope: {
        params: {
          ServiceName: { column: 'ServiceName' },
          Workflow: { column: 'DetectionName' },
        },
        bindings: [],
        where: ["Tier = 'backend'", 'IsDetection'],
      },
      values: {
        params: { ServiceName: 'checkout', Workflow: 'errors' },
        frameId: '+/detections/errors',
        hostFrameId: '',
      },
    });
  });

  it('binds the params above `inherit: false` without comparing them, and drops their where', () => {
    expect(
      serialize(
        viewScopeFor(
          testInterning.cached,
          [
            HOST,
            frame({ inherit: false, where: 'IsDetection' }),
            frame({ params: [{ Workflow: 'DetectionName' }] }),
          ],
          { ServiceName: 'checkout', Workflow: 'errors' },
          { frame: 'services/checkout' },
          {
            frameId: 'services/checkout/+/detections/errors',
            hostFrameId: 'services/checkout',
          },
        ),
      ),
    ).toEqual({
      scope: {
        params: { Workflow: { column: 'DetectionName' } },
        bindings: ['frame', 'ServiceName'],
        where: ['IsDetection'],
      },
      values: {
        params: { frame: 'services/checkout', ServiceName: 'checkout', Workflow: 'errors' },
        frameId: 'services/checkout/+/detections/errors',
        hostFrameId: 'services/checkout',
      },
    });
  });
});

describe('ViewScope predicates', () => {
  const where = q.cached.syntax.expression("Tier = 'backend'");
  const scope = viewScope(testInterning.cached, {
    params: { ServiceName: { column: 'service_name' }, Region: { column: 'region' } },
    bindings: [],
    where: [where],
  });

  it('binds a placeholder of each param for the parameterized view and the values for a resource', () => {
    const placeholders = scope.predicates;
    const bound = boundScopePredicates(testInterning.cached, scope, {
      params: { ServiceName: 'checkout' },
      frameId: 'services/checkout',
      hostFrameId: '',
    });
    expect({
      placeholders: placeholders.map(predicateText),
      bound: bound.map(predicateText),
      sharedWhere: placeholders[2] === where && bound[2] === where,
      oneRouteView: scope.predicates === placeholders,
    }).toEqual({
      placeholders: [
        'service_name = {ServiceName:String}',
        'region = {Region:String}',
        "Tier = 'backend'",
      ],
      bound: ["service_name = 'checkout'", 'region = {Region:String}', "Tier = 'backend'"],
      sharedWhere: true,
      oneRouteView: true,
    });
  });
});
