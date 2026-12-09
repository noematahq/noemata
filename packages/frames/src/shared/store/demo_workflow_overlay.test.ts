import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { applyOverlay, workflowsOverlay } from '../override/apply_overlay.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { demoFiles, packFiles } from '../testing/pack_files.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';

const PATH = '@frames/@opentelemetry/detectors.workflows.json';
const OVERRIDES = '@frames/@opentelemetry/detectors.workflows.overrides.json';
const GUIDE_FILES = [
  '@frames/@core/detections.templates.json',
  '@frames/@opentelemetry/guides.templates.json',
];

const files = { ...packFiles(), ...demoFiles() };

it('keeps the template files of the pack detectors under the demo overlay', () => {
  const base = MergedDocument.fromText(workflowsDocumentKind, files[PATH]!, {
    path: PATH,
    cached: testInterning.cached,
  });
  const merged = applyOverlay(workflowsOverlay, base, files[OVERRIDES]!, OVERRIDES);
  const refs = (document: MergedDocument<'workflows_file_definition'>) => ({
    templateFiles: [...document.refs.templateFiles].sort(),
    lazyTemplateFiles: [...document.refs.lazyTemplateFiles].sort(),
  });

  // The overlay changes detection parameters and states no `use`, and the
  // guides of the pack name their templates in `{ use }` and in Markdown cells.
  expect(refs(merged)).toEqual(refs(base));
  expect(refs(merged).lazyTemplateFiles).toEqual(expect.arrayContaining(GUIDE_FILES));
});

it('lists the guide templates among the dependencies of the overlaid detectors file', async () => {
  const store = (await createFrameFixture(files)).store();
  const dependencies = await store.getWorkflowFileDependencies(PATH, { lazyTemplates: true });

  expect(dependencies).toEqual(expect.arrayContaining([PATH, ...GUIDE_FILES]));
});
