import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { textContents, withHash, type File } from '@noemata/cwd/file_system';
import { DRAFT_FILES } from '@noemata/cwd/file_layer';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { installFramePacks, type FramePackInstallEntry } from '../init/install_frame_packs.ts';
import { syncPackFiles } from '../init/sync_pack_files.ts';
import { readUpgradeFiles, stageUpgradeFiles } from './staged_files.ts';
import { upgradeSummary } from './upgrade_review.ts';

let root: string;
let source: string;
let workspace: string;
let lifetime: AbortController;
let pack: FramePackInstallEntry;

beforeEach(async () => {
  lifetime = new AbortController();
  root = await fs.mkdtemp(path.join(tmpdir(), 'noemata-stage-upgrade-'));
  source = path.join(root, 'source');
  workspace = path.join(root, 'workspace');
  await fs.mkdir(source);
  await Promise.all(
    ['updated', 'edited', 'deleted', 'removed'].map((name) =>
      fs.writeFile(path.join(source, `${name}.md`), 'old'),
    ),
  );
  pack = {
    integrationId: 'test',
    integrationName: 'Test',
    integrationIcon: null,
    packDir: '@test',
    version: '1.0.0',
    pack: { dir: source },
  };
  await installFramePacks([pack], workspace, { report: false });
  await syncPackFiles(workspace);
});

afterEach(async () => {
  lifetime.abort();
  await fs.rm(root, { recursive: true, force: true });
});

it('reports a conflict in the original workspace file after earlier migrations change its text', async () => {
  const file = withHash({
    path: '@frames/example.page.json',
    contents: {
      string: [
        '{',
        '  "page": {',
        '    "@block/table": {',
        '      "from": { "@expr/workflows": {} },',
        '      "columns": [',
        '        { "value": "Name", "description": "A", "subtitle": "B" }',
        '      ]',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    },
  });
  const sourcePath = path.join(workspace, file.path);
  await fs.writeFile(sourcePath, textContents(file.contents));
  await expect(
    stageUpgradeFiles({
      files: [file],
      publicationBase: [file],
      completed: [],
      schemaVersion: 5,
      packs: [],
      workspace,
      signal: lifetime.signal,
    }),
  ).rejects.toThrow(
    `${workspace}/@frames/example.page.json:6:9: the column has both \`description\` and \`subtitle\`; keep one per-row line before upgrading.`,
  );
  expect(await fs.readFile(sourcePath, 'utf8')).toBe(textContents(file.contents));
});

it('refreshes upstream files while retaining edited and deleted pack files', async () => {
  const installed = path.join(workspace, '@frames/@test');
  await fs.writeFile(path.join(installed, 'edited.md'), 'local edit');
  await fs.rm(path.join(installed, 'deleted.md'));
  await Promise.all(
    ['updated', 'edited', 'deleted', 'added'].map((name) =>
      fs.writeFile(path.join(source, `${name}.md`), 'new'),
    ),
  );
  await fs.rm(path.join(source, 'removed.md'));
  const before = await readUpgradeFiles(checkoutDraft(workspace, lifetime.signal), lifetime.signal);
  await using staged = await stageUpgradeFiles({
    files: before,
    publicationBase: before,
    completed: [],
    schemaVersion: 5,
    packs: [pack],
    workspace,
    signal: lifetime.signal,
  });
  expect(
    Object.fromEntries(
      staged.files
        .filter(({ path }) => path.endsWith('.md'))
        .map((file) => [path.basename(file.path), file.contents]),
    ),
  ).toEqual({
    'updated.md': { string: 'new' },
    'edited.md': { string: 'local edit' },
    'added.md': { string: 'new' },
  });
  expect(await fs.readFile(path.join(installed, 'updated.md'), 'utf8')).toBe('old');
  expect(await fs.readFile(path.join(installed, 'removed.md'), 'utf8')).toBe('old');
});

it('relocates an orphaned resources override as one deletion and one addition', async () => {
  const resources = JSON.stringify(
    { resources: { entry_requests: { enabled: false, rollup: { from: 'spans' } } } },
    null,
    2,
  );
  await fs.mkdir(path.join(source, 'views/traces'), { recursive: true });
  await fs.writeFile(path.join(source, 'views/traces/acceleration.resources.json'), resources);
  await installFramePacks([pack], workspace, { report: false });
  await syncPackFiles(workspace);
  const orphan = '@frames/@test/services/acceleration.resources.overrides.json';
  await fs.mkdir(path.join(workspace, '@frames/@test/services'), { recursive: true });
  await fs.writeFile(
    path.join(workspace, orphan),
    JSON.stringify({ resources: { entry_requests: { enabled: true } } }, null, 2),
  );
  const before = await readUpgradeFiles(checkoutDraft(workspace, lifetime.signal), lifetime.signal);
  await using staged = await stageUpgradeFiles({
    files: before,
    publicationBase: before,
    completed: [],
    schemaVersion: 15,
    packs: [pack],
    workspace,
    signal: lifetime.signal,
  });
  const relocated = '@frames/@test/views/traces/acceleration.resources.overrides.json';
  const overrides = (files: readonly File[]) =>
    files.filter(({ path }) => path.endsWith('.resources.overrides.json'));
  expect(upgradeSummary(overrides(before), overrides(staged.files))).toBe(
    '1 added, 0 modified, 1 deleted',
  );
  expect(overrides(staged.files).map((file) => [file.path, file.contents])).toEqual([
    [
      relocated,
      {
        string: `${JSON.stringify(
          {
            $schema: '../../../../.data/schemas/resources.overrides.json',
            resources: { entry_requests: { enabled: true } },
          },
          null,
          2,
        )}\n`,
      },
    ],
  ]);
  // The staged draft lists the deletion against its served base and the new file.
  const listed = await staged.draft.list(DRAFT_FILES, null, lifetime.signal);
  expect(listed !== 'unchanged' && listed.tree.entries.get(orphan)).toEqual({
    path: orphan,
    deleted: true,
  });
  expect(listed !== 'unchanged' && listed.tree.entries.has(relocated)).toBe(true);
  expect((await staged.draft.bases(lifetime.signal)).get(orphan)).toBe(
    before.find((file) => file.path === orphan)!.hash,
  );
});

it('does not install a selected pack absent from the deployment', async () => {
  await using staged = await stageUpgradeFiles({
    files: [],
    publicationBase: [],
    completed: [],
    schemaVersion: 5,
    packs: [pack],
    workspace,
    signal: lifetime.signal,
  });
  expect(staged.files).toEqual([]);
});

it('uses verified local hashes when an old deployment has no published pack manifest', async () => {
  await fs.rm(path.join(workspace, '@frames/@test/.pack.json'));
  const before = await readUpgradeFiles(checkoutDraft(workspace, lifetime.signal), lifetime.signal);
  await fs.writeFile(path.join(source, 'updated.md'), 'new');
  await using staged = await stageUpgradeFiles({
    files: before,
    publicationBase: before,
    completed: [],
    schemaVersion: 5,
    packs: [pack],
    workspace,
    signal: lifetime.signal,
  });
  expect(staged.files.find((file) => file.path.endsWith('/updated.md'))?.contents).toEqual({
    string: 'new',
  });
  await fs.writeFile(path.join(workspace, '@frames/@test/updated.md'), 'unpublished edit');
  // The manifest is verified against served bytes while the candidate retains local edits.
  await using withEdit = await stageUpgradeFiles({
    files: await readUpgradeFiles(checkoutDraft(workspace, lifetime.signal), lifetime.signal),
    publicationBase: before,
    completed: [],
    schemaVersion: 5,
    packs: [pack],
    workspace,
    signal: lifetime.signal,
  });
  expect(withEdit.files.find((file) => file.path.endsWith('/updated.md'))?.contents).toEqual({
    string: 'unpublished edit',
  });
});

it('refuses a local install manifest that does not describe the old served pack', async () => {
  await fs.rm(path.join(workspace, '@frames/@test/.pack.json'));
  const before = await readUpgradeFiles(checkoutDraft(workspace, lifetime.signal), lifetime.signal);
  await fs.writeFile(path.join(source, 'updated.md'), 'new');
  await installFramePacks([pack], workspace, { report: false });
  await expect(
    stageUpgradeFiles({
      files: before,
      publicationBase: before,
      completed: [],
      schemaVersion: 5,
      packs: [pack],
      workspace,
      signal: lifetime.signal,
    }),
  ).rejects.toThrow('does not match its served files');
});

it('does not reinterpret current pack title links as historical row links', async () => {
  const contents = JSON.stringify({
    page: {
      '@block/table': {
        from: 'samples',
        link: { frame: 'details' },
        row_trigger: { click: { '@block/drawer': { '@block/text': 'details' } } },
      },
    },
  });
  await fs.writeFile(path.join(source, 'example.page.json'), contents);
  const before = await readUpgradeFiles(checkoutDraft(workspace, lifetime.signal), lifetime.signal);
  await using staged = await stageUpgradeFiles({
    files: before,
    publicationBase: before,
    completed: [],
    schemaVersion: 5,
    packs: [pack],
    workspace,
    signal: lifetime.signal,
  });
  const result = staged.files.find((file) => file.path.endsWith('/example.page.json'))!;
  expect(JSON.parse('string' in result.contents ? result.contents.string : '')).toMatchObject(
    JSON.parse(contents),
  );
});
