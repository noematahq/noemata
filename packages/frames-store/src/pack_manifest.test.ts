import { describe, expect, it } from 'vitest';
import { isPackManifestPath, packManifestPathsOf, parsePackManifest } from './pack_manifest.ts';
import { PackManifestInvalidError } from './pack_manifest_errors.ts';

describe('packManifestPathsOf', () => {
  it('lists one candidate per ancestor below @frames/, nearest first', () => {
    expect(packManifestPathsOf('@frames/acme/services/index.frame.json')).toEqual([
      '@frames/acme/services/.pack.json',
      '@frames/acme/.pack.json',
    ]);
  });

  it('lists none for a file directly under @frames/ or outside it', () => {
    expect([
      packManifestPathsOf('@frames/index.frame.json'),
      packManifestPathsOf('@data/acme/sample.csv'),
    ]).toEqual([[], []]);
  });
});

describe('isPackManifestPath', () => {
  it('matches the manifest file name under @frames/ only', () => {
    expect(
      ['@frames/acme/.pack.json', '@frames/.pack.json', '.data/packs/acme/.pack.json'].map(
        isPackManifestPath,
      ),
    ).toEqual([true, true, false]);
  });
});

describe('parsePackManifest', () => {
  it('returns the manifest fields', () => {
    const text = JSON.stringify({
      integrationId: 'acme',
      version: '1.2.3',
      title: 'Acme',
      icon: 'factory',
      files: [{ path: 'index.frame.json', sha256: 'a'.repeat(64) }],
    });
    expect(parsePackManifest(text, '@frames/acme/.pack.json')).toEqual(JSON.parse(text));
  });

  it('reads a missing title and icon as null', () => {
    const text = JSON.stringify({ integrationId: 'acme', version: '1', files: [] });
    expect(parsePackManifest(text, '@frames/acme/.pack.json')).toEqual({
      integrationId: 'acme',
      version: '1',
      title: null,
      icon: null,
      files: [],
    });
  });

  it.each([
    ['not JSON', '{'],
    ['no version', JSON.stringify({ integrationId: 'acme', files: [] })],
    [
      'an icon without a file',
      JSON.stringify({ integrationId: 'acme', version: '1', icon: {}, files: [] }),
    ],
    [
      'a numeric title',
      JSON.stringify({ integrationId: 'acme', version: '1', title: 1, files: [] }),
    ],
    [
      'a malformed file entry',
      JSON.stringify({ integrationId: 'acme', version: '1', files: [{}] }),
    ],
  ])('throws for %s', (_, text) => {
    expect(() => parsePackManifest(text, '@frames/acme/.pack.json')).toThrow(
      PackManifestInvalidError,
    );
  });
});
