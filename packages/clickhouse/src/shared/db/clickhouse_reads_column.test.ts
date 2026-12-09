import { describe, expect, it } from 'vitest';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import { clickhouseReadsColumn } from './clickhouse_reads_column.ts';

describe('clickhouseReadsColumn', () => {
  it('reads listed columns, their subcolumns and virtual columns, and any name of an unlisted table', () => {
    const listed = {
      ...NO_INSTALLED_RESOURCES,
      physicalColumns: new Set(['ServiceName', 'details', 'Attributes', 'Events.Name']),
    };
    const names = [
      'ServiceName',
      'details.region',
      'Attributes.k8s.pod.name',
      'Events.Name',
      '_partition_id',
      'HookName',
      'detailsRegion',
      'Events',
    ];
    expect({
      listed: Object.fromEntries(names.map((name) => [name, clickhouseReadsColumn(listed, name)])),
      unlisted: clickhouseReadsColumn(NO_INSTALLED_RESOURCES, 'HookName'),
    }).toEqual({
      listed: {
        ServiceName: true,
        'details.region': true,
        'Attributes.k8s.pod.name': true,
        'Events.Name': true,
        _partition_id: true,
        HookName: false,
        detailsRegion: false,
        Events: false,
      },
      unlisted: true,
    });
  });
});
