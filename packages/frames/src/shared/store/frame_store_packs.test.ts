import { describe, expect, it } from 'vitest';
import { hashFileContents } from '@noemata/cwd/file_system';
import type { PackManifest } from '@noemata/frames-store/pack_manifest.ts';
import { PackManifestInvalidError } from '@noemata/frames-store/pack_manifest_errors.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { diagnosticIds, serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import type { FrameStore } from './frame_store.ts';

const FRAME = JSON.stringify({ view: { tables: {} } });

function manifest(
  integrationId: string,
  files: Record<string, string>,
  display: Pick<PackManifest, 'title' | 'icon'> = { title: null, icon: null },
): string {
  const value: PackManifest = {
    integrationId,
    version: '1.2.3',
    ...display,
    files: Object.entries(files).map(([path, sha256]) => ({ path, sha256 })),
  };
  return JSON.stringify(value);
}

describe('FrameStore.listPacks', () => {
  it('lists pack versions and resolves icon and file paths to the workspace', async () => {
    const files = await createFrameFixture({
      '@frames/acme/.pack.json': manifest(
        'acme',
        { 'index.frame.json': 'a'.repeat(64) },
        { title: 'Acme', icon: 'factory' },
      ),
      '@frames/acme/nested/.pack.json': manifest('nested', {}),
      '@frames/brand/.pack.json': manifest(
        'brand',
        {},
        { title: 'Brand', icon: { file: 'a/icon.svg' } },
      ),
      '@frames/broken/.pack.json': '{',
    });

    expect(await files.store().listPacks()).toEqual([
      {
        dir: '@frames/acme',
        integrationId: 'acme',
        version: '1.2.3',
        title: 'Acme',
        icon: 'factory',
        files: new Set(['@frames/acme/index.frame.json']),
      },
      {
        dir: '@frames/acme/nested',
        integrationId: 'nested',
        version: '1.2.3',
        title: null,
        icon: null,
        files: new Set(),
      },
      {
        dir: '@frames/brand',
        integrationId: 'brand',
        version: '1.2.3',
        title: 'Brand',
        icon: { file: '@frames/brand/a/icon.svg' },
        files: new Set(),
      },
    ]);
  });
});

describe('FrameStore.packOf', () => {
  it('returns the nearest manifest that lists the path', async () => {
    const files = await createFrameFixture({
      '@frames/acme/.pack.json': manifest('acme', {
        'index.frame.json': 'a'.repeat(64),
        'nested/other.frame.json': 'b'.repeat(64),
      }),
      '@frames/acme/nested/.pack.json': manifest('nested', { 'index.frame.json': 'c'.repeat(64) }),
      '@frames/acme/index.frame.json': FRAME,
      '@frames/acme/mine.frame.json': FRAME,
      '@frames/acme/nested/index.frame.json': FRAME,
      '@frames/acme/nested/other.frame.json': FRAME,
    });
    const store = files.store();

    const paths = [
      '@frames/acme/index.frame.json',
      '@frames/acme/mine.frame.json',
      '@frames/acme/nested/index.frame.json',
      '@frames/acme/nested/other.frame.json',
    ];
    const origins = await Promise.all(paths.map((path) => store.packOf(path)));

    expect(Object.fromEntries(paths.map((path, index) => [path, origins[index]]))).toEqual({
      '@frames/acme/index.frame.json': {
        manifestPath: '@frames/acme/.pack.json',
        integrationId: 'acme',
        version: '1.2.3',
        sha256: 'a'.repeat(64),
      },
      '@frames/acme/mine.frame.json': null,
      '@frames/acme/nested/index.frame.json': {
        manifestPath: '@frames/acme/nested/.pack.json',
        integrationId: 'nested',
        version: '1.2.3',
        sha256: 'c'.repeat(64),
      },
      '@frames/acme/nested/other.frame.json': {
        manifestPath: '@frames/acme/.pack.json',
        integrationId: 'acme',
        version: '1.2.3',
        sha256: 'b'.repeat(64),
      },
    });
  });

  it('keeps manifests out of the routes and reads an edited manifest', async () => {
    const files = await createFrameFixture({
      '@frames/acme/.pack.json': manifest('acme', {}),
      '@frames/acme/index.frame.json': FRAME,
    });
    const store = files.store();
    expect(await store.packOf('@frames/acme/index.frame.json')).toBeNull();

    await files.write(
      '@frames/acme/.pack.json',
      manifest('acme', { 'index.frame.json': 'a'.repeat(64) }),
    );

    expect({
      entries: [...store.getFrameTree().entries.keys()],
      packs: [...store.getFrameTree().packs.keys()],
      origin: (await store.packOf('@frames/acme/index.frame.json'))?.integrationId,
    }).toEqual({
      entries: ['@frames/acme/index.frame.json'],
      packs: ['@frames/acme/.pack.json'],
      origin: 'acme',
    });
  });

  it('throws for a manifest that does not parse', async () => {
    const files = await createFrameFixture({
      '@frames/acme/.pack.json': JSON.stringify({ integrationId: 'acme', files: [] }),
      '@frames/acme/index.frame.json': FRAME,
    });

    await expect(files.store().packOf('@frames/acme/index.frame.json')).rejects.toSatisfy(
      PackManifestInvalidError.is,
    );
  });
});

describe('FrameStore.validateAll for pack files', () => {
  const PAGE = JSON.stringify({ title: 'Acme', page: { '@block/fragment': null } });
  const hash = (text: string) => hashFileContents({ string: text });
  /** {@link FRAME} serialized with different whitespace. */
  const EDITED_FRAME = JSON.stringify(JSON.parse(FRAME), null, 2);

  /** Validates a three-file pack after edits; a `null` value removes that file. */
  async function validate(
    edits: Record<string, string | null>,
    only?: ReadonlySet<string>,
  ): Promise<Record<string, string[]>> {
    const tree: Record<string, string | null> = {
      '@frames/acme/.pack.json': manifest('acme', {
        'index.frame.json': hash(FRAME),
        'index.page.json': hash(PAGE),
        'README.md': hash('# Acme'),
      }),
      '@frames/acme/index.frame.json': FRAME,
      '@frames/acme/index.page.json': PAGE,
      '@frames/acme/README.md': '# Acme',
      ...edits,
    };
    const files = await createFrameFixture(
      Object.fromEntries(
        Object.entries(tree).flatMap(([path, text]) => (text === null ? [] : [[path, text]])),
      ),
    );
    const { diagnostics } = await files
      .store()
      .validateAll(only === undefined ? undefined : { only });
    return serializeDiagnosticsById(diagnostics.errors);
  }

  it('accepts files whose hashes match the manifest', async () => {
    expect(await validate({})).toEqual({});
  });

  it('reports an edited file, pointing at its overlay when its kind takes one', async () => {
    expect(
      await validate({
        '@frames/acme/index.frame.json': EDITED_FRAME,
        '@frames/acme/README.md': '# Edited',
      }),
    ).toEqual({
      '@frames/acme/index.frame.json': [
        '- "@frames/acme/index.frame.json" differs from the file that pack "acme" installed. ' +
          'Revert the edit and make the change in "@frames/acme/index.frame.overrides.json".',
      ],
      '@frames/acme/README.md': [
        '- "@frames/acme/README.md" differs from the file that pack "acme" installed. Revert the edit.',
      ],
    });
  });

  it('reports a deleted file', async () => {
    expect(await validate({ '@frames/acme/index.page.json': null })).toEqual({
      '@frames/acme/index.page.json': [
        '- "@frames/acme/index.page.json", which pack "acme" installed, is missing. Restore the file.',
      ],
    });
  });

  it('checks only the selected files, or every file of a selected manifest', async () => {
    const edits = {
      '@frames/acme/index.frame.json': EDITED_FRAME,
      '@frames/acme/README.md': '# Edited',
    };
    expect({
      file: Object.keys(await validate(edits, new Set(['@frames/acme/README.md']))),
      manifest: Object.keys(await validate(edits, new Set(['@frames/acme/.pack.json']))),
    }).toEqual({
      file: ['@frames/acme/README.md'],
      manifest: ['@frames/acme/README.md', '@frames/acme/index.frame.json'],
    });
  });

  it('exempts a listed local file that the store leaves out, as publication does', async () => {
    const local = '@frames/acme/.local/team.workflows.json';
    const files = await createFrameFixture({
      '@frames/acme/.pack.json': manifest('acme', { '.local/team.workflows.json': hash('{}') }),
      '@frames/acme/index.frame.json': FRAME,
    });
    const errorsOf = async (store: FrameStore) =>
      diagnosticIds((await store.validateAll()).diagnostics.errors);
    expect({
      publication: await errorsOf(files.store({ localPaths: [] })),
      withoutLocal: await errorsOf(files.store({ local: false })),
      checkout: await errorsOf(files.store()),
    }).toEqual({ publication: [], withoutLocal: [], checkout: [local] });
  });

  it('reports an invalid manifest when a selected file could belong to it', async () => {
    const invalid = { '@frames/acme/.pack.json': '{' };
    const expected = {
      '@frames/acme/.pack.json': [
        expect.stringContaining('Pack manifest "@frames/acme/.pack.json" is invalid'),
      ],
    };
    expect({
      all: await validate(invalid),
      scoped: await validate(invalid, new Set(['@frames/acme/README.md'])),
    }).toEqual({ all: expected, scoped: expected });
  });
});
