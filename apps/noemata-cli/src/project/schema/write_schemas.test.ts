import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FILE_KIND } from '@noemata/frames-store/file_kinds.ts';
import { ts } from '@noemata/tinyschema';
import { SCHEMA_DRAFT } from '@noemata/frames-schema/schema_document_set.ts';
import { projectConfigSchema } from '@noemata/project-config/project_config.ts';
import { loadIntegrations } from '../../integrations/load_integrations.ts';
import { getProjectPaths } from '../project_paths.ts';
import {
  schemaRef,
  withInstalledIntegrationSchemas,
  writeProjectSchemas,
} from './write_schemas.ts';

describe('writeProjectSchemas', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-schema-'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('generates the project and frame JSON Schemas under noemata/schemas/', async () => {
    const paths = getProjectPaths({ name: 'p', dir, config: {}, local: {}, worktreeName: null });
    await writeProjectSchemas(paths, []);

    const project = JSON.parse(await fsp.readFile(paths.schemas.projectSchema, 'utf-8'));
    const frame = JSON.parse(
      await fsp.readFile(path.join(paths.schemas.dir, FILE_KIND.frame.schemaFile), 'utf-8'),
    );
    const page = JSON.parse(
      await fsp.readFile(path.join(paths.schemas.dir, FILE_KIND.page.schemaFile), 'utf-8'),
    );

    // A real JSON Schema document keyed on the definitions we serialize.
    expect(project.$ref).toContain('ProjectConfig');
    expect(project.$defs.ProjectConfig.properties).toHaveProperty('db');
    expect(project.$defs.ProjectConfig.properties).toHaveProperty('$schema');

    const local = JSON.parse(await fsp.readFile(paths.schemas.projectLocalSchema, 'utf-8'));
    expect(Object.keys(local.$defs.ProjectLocalConfig.properties)).toEqual(['$schema', 'agents']);

    expect(frame.$ref).toContain('FrameDefinition');
    expect(frame.$defs.FrameDefinition.properties).toHaveProperty('view');
    expect(frame.$defs.FrameDefinition.properties).toHaveProperty('$schema');

    expect(page.$ref).toContain('PageDefinition');
    expect(page.$defs.PageDefinition.properties).toHaveProperty('page');
    expect(page.$defs.PageDefinition.properties).toHaveProperty('$schema');

    // The block vocabulary lives in its own file and is reached by `$ref`, not
    // re-inlined into every root.
    expect(frame.$defs).not.toHaveProperty('Block');
    expect(JSON.stringify(frame)).toContain('blocks.json#/$defs/');
  });

  it('resolves every cross-document $ref against a sibling file that defines it', async () => {
    // The whole layout rests on this: a root only validates because its
    // `<file>.json#/$defs/<name>` refs land on a sibling written to that exact
    // name. A dangling one degrades silently to "no validation" in the editor.
    const paths = getProjectPaths({ name: 'p', dir, config: {}, local: {}, worktreeName: null });
    await writeProjectSchemas(paths, []);

    const files = await fsp.readdir(paths.schemas.dir);
    const defsByFile = new Map(
      await Promise.all(
        files.map(
          async (file) =>
            [
              file,
              JSON.parse(await fsp.readFile(path.join(paths.schemas.dir, file), 'utf-8')),
            ] as const,
        ),
      ),
    );

    const dangling: string[] = [];
    for (const [file, doc] of defsByFile) {
      for (const ref of collectRefs(doc)) {
        const [target, pointer] = ref.split('#');
        const name = pointer?.replace('/$defs/', '');
        const targetDoc = target === '' ? doc : defsByFile.get(target);
        if (!name || targetDoc?.$defs?.[name] === undefined) {
          dangling.push(`${file} -> ${ref}`);
        }
      }
    }
    expect(dangling).toEqual([]);

    // Every document sits at its own `$id`, which is what makes the relative
    // refs above resolve on disk. `project.json` and `project.local.json` are
    // exempt: each is standalone, nothing `$ref`s it, and `ts.standalone`
    // names it generically.
    const standalone = [paths.schemas.projectSchema, paths.schemas.projectLocalSchema].map((file) =>
      path.basename(file),
    );
    for (const [file, doc] of defsByFile) {
      if (standalone.includes(file)) {
        continue;
      }
      expect(doc.$id).toBe(file);
    }
  });

  it('writes minified JSON — these are machine-read, never reviewed in a diff', async () => {
    const paths = getProjectPaths({ name: 'p', dir, config: {}, local: {}, worktreeName: null });
    await writeProjectSchemas(paths, []);

    const raw = await fsp.readFile(
      path.join(paths.schemas.dir, FILE_KIND.frame.schemaFile),
      'utf-8',
    );
    expect(raw.trimEnd()).not.toContain('\n');
  });

  it('does not rewrite unchanged schema files', async () => {
    const paths = getProjectPaths({ name: 'p', dir, config: {}, local: {}, worktreeName: null });
    await writeProjectSchemas(paths, []);
    const firstMtime = (await fsp.stat(paths.schemas.projectSchema)).mtimeMs;

    await new Promise((resolve) => setTimeout(resolve, 10));
    await writeProjectSchemas(paths, []);

    expect((await fsp.stat(paths.schemas.projectSchema)).mtimeMs).toBe(firstMtime);
  });
});

/** Every `$ref` string reachable in a JSON Schema document. */
function collectRefs(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectRefs(item, into);
    }
    return into;
  }
  if (value === null || typeof value !== 'object') {
    return into;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === '$ref' && typeof child === 'string') {
      into.push(child);
    } else {
      collectRefs(child, into);
    }
  }
  return into;
}

describe('schemaRef', () => {
  it('prefixes a downward reference (including a dotdir) with ./', () => {
    expect(schemaRef('/proj', '/proj/.data/schemas/project.json')).toBe(
      './.data/schemas/project.json',
    );
  });

  it('computes the relative path from a nested frame to the schema', () => {
    expect(schemaRef('/proj/@frames/@demo/nested/sub', '/proj/.data/schemas/frame.json')).toBe(
      '../../../../.data/schemas/frame.json',
    );
  });
});

function installedDefinition(document: unknown): Record<string, unknown> {
  const defs = (document as { $defs: Record<string, Record<string, unknown>> }).$defs;
  return defs.ProjectInstalledIntegrationsConfig;
}

describe('withInstalledIntegrationSchemas', () => {
  const base = ts.standalone(projectConfigSchema, { draft: SCHEMA_DRAFT });

  it('embeds every shipped integration under its id and keeps other ids open', async () => {
    const integrations = await loadIntegrations();
    const installed = installedDefinition(withInstalledIntegrationSchemas(base, integrations));
    expect(Object.keys(installed.properties as object).sort()).toEqual(
      integrations.map((integration) => integration.id).sort(),
    );
    expect(installed.additionalProperties).toEqual({ type: 'object', additionalProperties: true });
  });

  it('copies the settings schema without its $schema keyword', () => {
    const installed = installedDefinition(
      withInstalledIntegrationSchemas(base, [
        {
          id: 'demo',
          settingsSchema: {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            properties: { flag: { type: 'boolean' } },
          },
        },
        { id: 'plain', settingsSchema: null },
      ]),
    );
    expect(installed.properties).toEqual({
      demo: { type: 'object', properties: { flag: { type: 'boolean' } } },
      plain: { type: 'object', properties: {}, additionalProperties: false },
    });
  });

  it('leaves the rest of the document untouched', async () => {
    const defsOf = (document: unknown): Record<string, unknown> => {
      const { ProjectInstalledIntegrationsConfig: _omit, ...rest } = (
        document as { $defs: Record<string, unknown> }
      ).$defs;
      return rest;
    };
    expect(defsOf(withInstalledIntegrationSchemas(base, await loadIntegrations()))).toEqual(
      defsOf(base),
    );
  });
});
