import { describe, expect, test } from 'vitest';
import type {
  CatalogFileFields,
  TemplateCatalogRow,
} from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { workspaceCatalogs } from '../testing/workspace_catalogs.ts';
import { CatalogEntryError } from './catalog_entry_error.ts';
import { rowsWithErrors } from './catalog_kind.ts';

const catalogs = workspaceCatalogs({
  fileFrameOf: (path) =>
    path.startsWith('@frames/hosts/')
      ? { frameDocumentId: 'hosts', routeId: 'hosts', matchedPath: 'hosts', frameId: 'hosts' }
      : null,
});

const row = (path: string, name: string): TemplateCatalogRow => ({
  Ref: `${path}#/block/${name}`,
  Name: name,
  Path: path,
  FrameId: null,
  Route: null,
  OwnerFrameId: '',
  Local: false,
  Kind: 'block',
  Description: null,
  Parameters: null,
  Configure: null,
  Steps: null,
  Error: null,
});

const errorRow = (fields: CatalogFileFields, error: string): TemplateCatalogRow => ({
  ...fields,
  Kind: null,
  Description: null,
  Parameters: null,
  Configure: null,
  Steps: null,
  Error: error,
});

const entryError = (path: string, name: string, message: string) => ({
  path,
  error: new CatalogEntryError(`${path}#/block/${name}`, name, new Error(message)),
});

describe('rowsWithErrors', () => {
  test('applies entry and file errors, adds rows for what did not list, and sorts by ref', () => {
    const listed = '@frames/a.templates.json';
    const rows = rowsWithErrors(
      catalogs,
      [row(listed, 'kept'), row(listed, 'flagged')],
      [
        entryError(listed, 'flagged', 'bad body'),
        entryError(listed, 'gone', 'no such ref'),
        { path: listed, error: new Error('Duplicate key') },
        { path: listed, error: new Error('Duplicate key') },
        { path: '@frames/hosts/broken.templates.json', error: new Error('Unexpected end') },
      ],
      [],
      errorRow,
    );
    expect(
      rows.map(({ Ref, Name, FrameId, Kind, Error }) => ({ Ref, Name, FrameId, Kind, Error })),
    ).toEqual([
      {
        Ref: '@frames/a.templates.json#/block/flagged',
        Name: 'flagged',
        FrameId: null,
        Kind: 'block',
        Error: 'bad body\nDuplicate key',
      },
      {
        Ref: '@frames/a.templates.json#/block/gone',
        Name: 'gone',
        FrameId: null,
        Kind: null,
        Error: 'no such ref\nDuplicate key',
      },
      {
        Ref: '@frames/a.templates.json#/block/kept',
        Name: 'kept',
        FrameId: null,
        Kind: 'block',
        Error: 'Duplicate key',
      },
      {
        Ref: '@frames/hosts/broken.templates.json',
        Name: 'broken',
        FrameId: 'hosts',
        Kind: null,
        Error: 'Unexpected end',
      },
    ]);
  });

  test('sets a plan error on the rows of its file without another error, or adds a file row', () => {
    const path = '@frames/a.templates.json';
    const rows = rowsWithErrors(
      catalogs,
      [row(path, 'clean')],
      [entryError(path, 'broken', 'bad')],
      [
        { path, error: new Error('Not compared') },
        { path: '@frames/b.templates.json', error: new Error('Not compared') },
      ],
      errorRow,
    );
    expect(rows.map(({ Ref, Error }) => ({ Ref, Error }))).toEqual([
      { Ref: '@frames/a.templates.json#/block/broken', Error: 'bad' },
      { Ref: '@frames/a.templates.json#/block/clean', Error: 'Not compared' },
      { Ref: '@frames/b.templates.json', Error: 'Not compared' },
    ]);
  });
});
