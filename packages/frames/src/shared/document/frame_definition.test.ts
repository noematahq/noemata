import { describe, expect, it } from 'vitest';
import {
  frameParamPointer,
  frameParams,
  type FrameDefinition,
} from '@noemata/frames-schema/document/frame_definition.ts';

function withParams(params: NonNullable<FrameDefinition['scope']>['params']): FrameDefinition {
  return { scope: { params }, view: { tables: {} } };
}

describe('frameParams', () => {
  it('reads a list of names, a column map, and a list mixing both', () => {
    expect({
      list: frameParams(withParams(['HostName'])),
      map: frameParams(withParams({ Database: 'database' })),
      mixed: frameParams(
        withParams(['HostName', { Namespace: 'k8s_namespace', ServiceName: 'service_name' }]),
      ),
      none: frameParams({ view: { tables: {} } }),
    }).toEqual({
      list: [{ name: 'HostName', column: 'HostName' }],
      map: [{ name: 'Database', column: 'database' }],
      mixed: [
        { name: 'HostName', column: 'HostName' },
        { name: 'Namespace', column: 'k8s_namespace' },
        { name: 'ServiceName', column: 'service_name' },
      ],
      none: [],
    });
  });
});

describe('frameParamPointer', () => {
  it('points at the list entry or map key that declares the param', () => {
    const mixed = withParams(['HostName', { ServiceName: 'service_name' }]);
    expect({
      listName: frameParamPointer(mixed, 'HostName'),
      listMapKey: frameParamPointer(mixed, 'ServiceName'),
      mapKey: frameParamPointer(withParams({ Database: 'database' }), 'Database'),
      undeclared: frameParamPointer(mixed, 'Missing'),
    }).toEqual({
      listName: '/scope/params/0',
      listMapKey: '/scope/params/1/ServiceName',
      mapKey: '/scope/params/Database',
      undeclared: '/scope/params',
    });
  });
});
