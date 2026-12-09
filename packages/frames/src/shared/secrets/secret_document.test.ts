import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';

describe('secret declarations', () => {
  it('validates declarations and invalidates edited metadata', async () => {
    const files = await createFrameFixture({
      '@frames/token.secret.json': {
        description: 'Notification credential',
        source: { managed: { revision: 'r1' } },
      },
    });
    const store = files.store();
    expect((await store.validateAll()).ok).toBe(true);
    await files.write(
      '@frames/token.secret.json',
      '{"description":"Notification credential","value":"plaintext"}',
    );
    expect(serializeDiagnosticsById((await store.validateAll()).diagnostics.errors)).toEqual({
      '@frames/token.secret.json': [
        '/ Instance does not have required property "source".',
        '/ Unexpected property "value"',
      ],
    });
    await files.write('@frames/token.secret.json', {
      description: 'Notification credential',
      source: { managed: { revision: 'r1' } },
    });
    expect((await store.validateAll()).ok).toBe(true);
  });

  it.each(['../../outside.secret.json', '@elsewhere/token.secret.json', './token.txt'])(
    'rejects invalid secret reference paths in template parameters: %s',
    (path) => {
      expect(() =>
        MergedDocument.fromText(
          templatesDocumentKind,
          JSON.stringify({
            templates: {
              expressions: {
                configured: {
                  reference: {
                    '@expr/use': {
                      ref: './library.templates.json#send',
                      params: { credential: { '@expr/secret': path } },
                    },
                  },
                },
              },
            },
          }),
          { path: '@frames/team.templates.json', cached: testInterning.cached },
        ),
      ).toThrow();
    },
  );
});
