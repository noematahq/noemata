import { describe, expect, it } from 'vitest';
import { addSchemaKey, schemaKeyRef, withSchemaKey } from './schema_key.ts';

describe('schemaKeyRef', () => {
  it('points from each authored file at its kind schema in .data/schemas', () => {
    expect(
      Object.fromEntries(
        [
          '@frames/shop/index.frame.json',
          '@frames/@clickhouse/views/queries/system_logs.resources.overrides.json',
          'root.workflows.json',
          '@frames/shop/data.json',
        ].map((path) => [path, schemaKeyRef(path)]),
      ),
    ).toEqual({
      '@frames/shop/index.frame.json': '../../.data/schemas/frame.json',
      '@frames/@clickhouse/views/queries/system_logs.resources.overrides.json':
        '../../../../.data/schemas/resources.overrides.json',
      'root.workflows.json': './.data/schemas/workflows.json',
      '@frames/shop/data.json': null,
    });
  });
});

describe('withSchemaKey', () => {
  it('keeps tab indentation and CRLF line endings', () => {
    expect(withSchemaKey('{\r\n\t"title": "Shop"\r\n}\r\n', './frame.json')).toBe(
      '{\r\n\t"$schema": "./frame.json",\r\n\t"title": "Shop"\r\n}\r\n',
    );
  });

  it('adds $schema to an empty object', () => {
    expect(withSchemaKey('{}\n', './frame.json')).toBe('{\n  "$schema": "./frame.json"\n}\n');
  });
});

describe('addSchemaKey', () => {
  it('adds the key to a file without one and leaves other files alone', () => {
    const file = (path: string, text: string) => ({ path, hash: 'h', contents: { string: text } });
    expect({
      added: addSchemaKey(file('@frames/shop/index.frame.json', '{\n  "title": "Shop"\n}\n'))
        ?.contents,
      present: addSchemaKey(
        file('@frames/shop/index.frame.json', '{\n  "$schema": "./x.json"\n}\n'),
      ),
      other: addSchemaKey(file('@frames/shop/data.json', '{}\n')),
      broken: addSchemaKey(file('@frames/shop/index.frame.json', '{ not json')),
      commented: addSchemaKey(
        file('@frames/shop/index.frame.json', '{\n  // Shop\n  "title": "Shop",\n}\n'),
      )?.contents,
    }).toEqual({
      added: {
        string: '{\n  "$schema": "../../.data/schemas/frame.json",\n  "title": "Shop"\n}\n',
      },
      present: null,
      other: null,
      broken: null,
      commented: {
        string:
          '{\n  "$schema": "../../.data/schemas/frame.json",\n  // Shop\n  "title": "Shop",\n}\n',
      },
    });
  });
});
