import { describe, expect, it } from 'vitest';
import type { InstalledPackFile } from '@noemata/frames-store/pack_manifest.ts';
import { PackManifestInvalidError } from '@noemata/frames-store/pack_manifest_errors.ts';
import { createFileAccess } from './file_access.ts';

const PACK: InstalledPackFile = {
  manifestPath: '@frames/@opentelemetry/.pack.json',
  integrationId: '@opentelemetry',
  version: '0.1.0',
  sha256: 'abc',
};

describe('createFileAccess', () => {
  it('classifies paths by write scope and pack manifest', async () => {
    const access = createFileAccess(
      { acceptsWrites: (path) => !path.startsWith('@frames/published/') },
      {
        packOf: async (path) => {
          if (path.startsWith('@frames/broken/')) {
            throw new PackManifestInvalidError('@frames/broken/.pack.json', 'it is not valid JSON');
          }
          return path.startsWith('@frames/@opentelemetry/') ? PACK : null;
        },
      },
    );
    const paths = [
      '@frames/mine/index.frame.json',
      '@frames/published/index.frame.json',
      '@frames/@opentelemetry/svc/svc.workflows.json',
      '@frames/@opentelemetry/README.md',
      '@frames/broken/index.frame.json',
      '@frames/@opentelemetry/.pack.json',
    ];

    const results = await Promise.all(paths.map(access));

    expect(Object.fromEntries(paths.map((path, index) => [path, results[index]]))).toEqual({
      '@frames/mine/index.frame.json': { type: 'writable' },
      '@frames/published/index.frame.json': { type: 'no_writable_layer' },
      '@frames/@opentelemetry/svc/svc.workflows.json': {
        type: 'managed',
        integrationId: '@opentelemetry',
        overlayPath: '@frames/@opentelemetry/svc/svc.workflows.overrides.json',
      },
      '@frames/@opentelemetry/README.md': {
        type: 'managed',
        integrationId: '@opentelemetry',
        overlayPath: null,
      },
      '@frames/broken/index.frame.json': { type: 'writable' },
      '@frames/@opentelemetry/.pack.json': { type: 'pack_manifest' },
    });
  });
});
